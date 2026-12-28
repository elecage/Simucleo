//! Simucleo's own Cortex-M4F (ARMv7E-M + FPv4-SP) interpreter.
//!
//! * [`thumb16`] / [`thumb32`] – instruction decode and execute
//! * [`dsp`] – DSP extension (SIMD, saturating, packing)
//! * [`fpu`] – single-precision floating point
//!
//! Timing is an approximation of the Cortex-M4 cycle counts (1 cycle per
//! instruction, +1 per data access, +2 for a taken branch, …); the simulator
//! is functionally accurate, not cycle-exact.

mod alu;
mod dsp;
mod fpu;
mod thumb16;
mod thumb32;

use std::collections::BTreeSet;

use simucleo_core::bus::{AccessSize, Bus, BusError};
use simucleo_core::cortexm::{
    control, exc, executable_by_default, psr, CortexM, Fault, Lockup, MpuAccess,
};
use simucleo_core::cpu::{CpuBackend, Registers, RunResult, StopReason, Watchpoint};
use simucleo_core::Cycles;

/// Cycles for exception entry and return (Cortex-M4: 12 each, without FP).
const EXCEPTION_ENTRY_CYCLES: u64 = 12;

/// Why an instruction did not complete normally.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub(crate) enum Trap {
    Fault(Fault),
    Unimplemented(u32),
    /// BKPT: halt for the debugger.
    Halt,
}

impl From<Fault> for Trap {
    fn from(f: Fault) -> Self {
        Trap::Fault(f)
    }
}

pub(crate) type Exec = Result<(), Trap>;

/// Bus plus system control space, as seen by one instruction.
pub(crate) struct Ctx<'a> {
    pub bus: &'a mut dyn Bus,
    pub sys: &'a mut CortexM,
}

#[derive(Debug, Default)]
pub struct ArmV7M {
    /// R0–R14 (R13 is the active stack pointer). R15 is `pc`.
    r: [u32; 16],
    /// Address of the next instruction to execute.
    pc: u32,
    n: bool,
    z: bool,
    c: bool,
    v: bool,
    q: bool,
    ge: u8,
    /// EPSR.IT
    it: u8,
    /// EPSR.T
    t: bool,
    ipsr: u16,
    /// Banked stack pointer that is *not* currently in r[13].
    other_sp: u32,
    primask: u32,
    basepri: u32,
    faultmask: u32,
    control: u32,
    s: [u32; 32],
    fpscr: u32,

    exclusive: Option<u32>,
    event: bool,
    sleeping: bool,
    /// The core sleeps in WFE (woken by events) rather than WFI.
    sleep_wfe: bool,

    breakpoints: BTreeSet<u32>,
    /// Breakpoint address we stopped at; it is skipped once on resume.
    resume_from_bp: Option<u32>,
    /// The instruction is where the core halted: a BKPT there does nothing.
    past_bkpt: bool,
    watchpoints: Vec<Watchpoint>,
    /// A data access that hit a watchpoint: (address, write). The core
    /// stops once the instruction is done.
    watch_hit: Option<(u32, bool)>,

    // Per-instruction scratch.
    /// LDRT, STRT and their kin: the access is an unprivileged one.
    unpriv: bool,
    next_pc: u32,
    cyc: u64,
    it_written: bool,
    svc: bool,
    exc_return: Option<u32>,
    /// The instruction accessed peripheral space (see `Bus::poll`).
    periph_touched: bool,
    /// The instruction branched to itself.
    self_loop: bool,
    /// The instruction was a taken backward branch.
    back_branch: bool,
    /// Number of stores so far (busy-wait detection).
    stores: u64,
    /// Number of FP instructions so far (busy-wait detection).
    fp_ops: u64,
    /// Busy-wait detection: state at the last visit of recent loop heads
    /// (a loop that calls a function has several backward branches).
    loop_watch: [Option<LoopWatch>; 4],
    loop_watch_next: usize,
}

/// Architectural state at a loop head, for busy-wait detection.
#[derive(Debug, Clone, PartialEq, Eq)]
struct LoopState {
    head: u32,
    r: [u32; 15],
    psr: u32,
    masks: [u32; 4],
    fpscr: u32,
}

#[derive(Debug, Clone)]
struct LoopWatch {
    state: LoopState,
    cycle: Cycles,
    stores: u64,
    fp_ops: u64,
    epoch: u64,
    time_reads: u64,
}

impl ArmV7M {
    pub fn new() -> Self {
        Self {
            t: true,
            ..Default::default()
        }
    }

    // ---------------------------------------------------------- registers

    #[inline]
    pub(crate) fn reg(&self, n: u32) -> u32 {
        if n == 15 {
            self.pc.wrapping_add(4)
        } else {
            self.r[n as usize]
        }
    }

    /// Write a register; R15 writes are `ALUWritePC` (simple branch).
    #[inline]
    pub(crate) fn set_reg(&mut self, n: u32, v: u32) {
        match n {
            15 => self.branch_write_pc(v),
            13 => self.r[13] = v & !3,
            _ => self.r[n as usize] = v,
        }
    }

    /// `Align(PC, 4)` as used by literal loads and ADR.
    #[inline]
    pub(crate) fn pc_aligned(&self) -> u32 {
        self.pc.wrapping_add(4) & !3
    }

    pub(crate) fn branch_write_pc(&mut self, addr: u32) {
        self.next_pc = addr & !1;
        self.self_loop = self.next_pc == self.pc;
        self.back_branch = self.next_pc < self.pc;
        self.cyc += 2;
    }

    /// `BXWritePC` / `LoadWritePC`: interworking branch, or exception return
    /// when an EXC_RETURN value is written in Handler mode.
    pub(crate) fn bx_write_pc(&mut self, addr: u32) {
        if self.ipsr != 0 && addr >> 28 == 0xF {
            self.exc_return = Some(addr);
            self.cyc += 2;
            return;
        }
        self.t = addr & 1 != 0;
        self.next_pc = addr & !1;
        self.back_branch = self.next_pc < self.pc;
        self.cyc += 2;
    }

    #[inline]
    pub(crate) fn in_it_block(&self) -> bool {
        self.it & 0xF != 0
    }

    #[inline]
    pub(crate) fn set_nz(&mut self, v: u32) {
        self.n = v >> 31 != 0;
        self.z = v == 0;
    }

    #[inline]
    pub(crate) fn set_nzcv(&mut self, v: u32, c: bool, ov: bool) {
        self.set_nz(v);
        self.c = c;
        self.v = ov;
    }

    pub(crate) fn cond_passed(&self, cond: u32) -> bool {
        let r = match cond >> 1 {
            0 => self.z,
            1 => self.c,
            2 => self.n,
            3 => self.v,
            4 => self.c && !self.z,
            5 => self.n == self.v,
            6 => self.n == self.v && !self.z,
            _ => true,
        };
        if cond & 1 != 0 && cond != 0xF {
            !r
        } else {
            r
        }
    }

    fn apsr(&self) -> u32 {
        (self.n as u32) << 31
            | (self.z as u32) << 30
            | (self.c as u32) << 29
            | (self.v as u32) << 28
            | (self.q as u32) << 27
            | (self.ge as u32) << psr::GE_SHIFT
    }

    fn set_apsr(&mut self, v: u32) {
        self.n = v & psr::N != 0;
        self.z = v & psr::Z != 0;
        self.c = v & psr::C != 0;
        self.v = v & psr::V != 0;
        self.q = v & psr::Q != 0;
        self.ge = ((v >> psr::GE_SHIFT) & 0xF) as u8;
    }

    fn xpsr(&self) -> u32 {
        let x = self.apsr() | self.ipsr as u32 | if self.t { psr::T } else { 0 };
        psr::with_it(x, self.it)
    }

    /// Is the process stack (PSP) the one in r[13]?
    fn psp_active(&self) -> bool {
        self.ipsr == 0 && self.control & control::SPSEL != 0
    }

    pub(crate) fn msp(&self) -> u32 {
        if self.psp_active() {
            self.other_sp
        } else {
            self.r[13]
        }
    }

    pub(crate) fn psp(&self) -> u32 {
        if self.psp_active() {
            self.r[13]
        } else {
            self.other_sp
        }
    }

    pub(crate) fn set_msp(&mut self, v: u32) {
        if self.psp_active() {
            self.other_sp = v & !3;
        } else {
            self.r[13] = v & !3;
        }
    }

    pub(crate) fn set_psp(&mut self, v: u32) {
        if self.psp_active() {
            self.r[13] = v & !3;
        } else {
            self.other_sp = v & !3;
        }
    }

    /// Write CONTROL, re-banking SP if SPSEL changes (Thread mode only).
    pub(crate) fn write_control(&mut self, v: u32) {
        let (msp, psp) = (self.msp(), self.psp());
        let mut mask = control::NPRIV | control::FPCA;
        if self.ipsr == 0 {
            mask |= control::SPSEL;
        }
        self.control = (self.control & !mask) | (v & mask);
        self.load_sp_banks(msp, psp);
    }

    fn load_sp_banks(&mut self, msp: u32, psp: u32) {
        if self.psp_active() {
            self.r[13] = psp;
            self.other_sp = msp;
        } else {
            self.r[13] = msp;
            self.other_sp = psp;
        }
    }

    pub(crate) fn privileged(&self) -> bool {
        self.ipsr != 0 || self.control & control::NPRIV == 0
    }

    // ------------------------------------------------------------- memory

    #[inline]
    pub(crate) fn read(&mut self, ctx: &mut Ctx, addr: u32, size: AccessSize) -> Result<u32, Trap> {
        self.cyc += 1;
        if ctx.sys.mpu_on {
            self.check_mpu(ctx, addr, size.bytes(), MpuAccess::Read)?;
        }
        if addr >= 0xE000_0000 {
            self.check_system_space(ctx, addr, false)?;
            return Ok(ctx.sys.read(addr, size).unwrap_or(0));
        }
        if addr >= 0x4000_0000 {
            self.periph_touched = true;
        }
        let v = ctx
            .bus
            .read(addr, size)
            .map_err(|_| Trap::Fault(Fault::PreciseBus { addr }))?;
        if !self.watchpoints.is_empty() {
            self.check_watch(addr, size, false);
        }
        if ctx.sys.trace_data {
            self.trace_data(ctx, addr, size, v, false);
        }
        Ok(v)
    }

    /// Priority of NMI, HardFault or FAULTMASK: the MPU may be off there.
    fn negative_priority(&self) -> bool {
        matches!(self.ipsr, 2 | 3) || self.faultmask != 0
    }

    fn check_mpu(&self, ctx: &Ctx, addr: u32, bytes: u32, access: MpuAccess) -> Exec {
        let privileged = self.privileged() && !self.unpriv;
        if ctx
            .sys
            .mpu_allows(addr, bytes, access, privileged, self.negative_priority())
        {
            return Ok(());
        }
        Err(Trap::Fault(if access == MpuAccess::Execute {
            Fault::InstructionAccess { addr }
        } else {
            Fault::DataAccess { addr }
        }))
    }

    /// The system control space is for privileged code (else a BusFault),
    /// except STIR with CCR.USERSETMPEND.
    #[inline]
    fn check_system_space(&self, ctx: &Ctx, addr: u32, write: bool) -> Exec {
        if self.privileged() && !self.unpriv || addr >> 12 != 0xE000E {
            return Ok(());
        }
        if write && addr == 0xE000_EF00 && ctx.sys.ccr & 2 != 0 {
            return Ok(());
        }
        Err(Trap::Fault(Fault::PreciseBus { addr }))
    }

    /// Note a data access that hits a watchpoint (the first one counts).
    fn check_watch(&mut self, addr: u32, size: AccessSize, write: bool) {
        if self.watch_hit.is_none()
            && self
                .watchpoints
                .iter()
                .any(|w| w.hits(addr, size.bytes(), write))
        {
            self.watch_hit = Some((addr, write));
        }
    }

    #[inline]
    pub(crate) fn write(&mut self, ctx: &mut Ctx, addr: u32, size: AccessSize, value: u32) -> Exec {
        self.cyc += 1;
        self.stores += 1;
        if ctx.sys.mpu_on {
            self.check_mpu(ctx, addr, size.bytes(), MpuAccess::Write)?;
        }
        if addr >= 0xE000_0000 {
            self.check_system_space(ctx, addr, true)?;
            return ctx
                .sys
                .write(addr, size, value)
                .map_err(|_| Trap::Fault(Fault::PreciseBus { addr }));
        }
        if addr >= 0x4000_0000 {
            self.periph_touched = true;
        }
        ctx.bus
            .write(addr, size, value)
            .map_err(|_| Trap::Fault(Fault::PreciseBus { addr }))?;
        if !self.watchpoints.is_empty() {
            self.check_watch(addr, size, true);
        }
        if ctx.sys.trace_data {
            self.trace_data(ctx, addr, size, value, true);
        }
        Ok(())
    }

    /// A data access for the DWT's data trace comparators.
    #[cold]
    fn trace_data(&self, ctx: &mut Ctx, addr: u32, size: AccessSize, value: u32, write: bool) {
        let bytes = size.bytes();
        let value = if bytes == 4 {
            value
        } else {
            value & ((1u32 << (8 * bytes)) - 1)
        };
        let (demcr, cycle) = (ctx.sys.demcr, ctx.sys.cycles);
        ctx.sys
            .trace
            .data_access(demcr, cycle, addr, bytes as u8, value, write, self.pc);
    }

    /// Unaligned word/halfword accesses are allowed unless CCR.UNALIGN_TRP.
    pub(crate) fn check_unaligned(&self, ctx: &Ctx, addr: u32, size: AccessSize) -> Exec {
        if addr & (size.bytes() - 1) != 0 && ctx.sys.ccr & (1 << 3) != 0 {
            return Err(Fault::Unaligned.into());
        }
        Ok(())
    }

    /// LDM/STM/LDRD/STRD/LDREX and friends always require alignment.
    pub(crate) fn check_aligned(&self, addr: u32, size: u32) -> Exec {
        if addr & (size - 1) != 0 {
            return Err(Fault::Unaligned.into());
        }
        Ok(())
    }

    pub(crate) fn read_u32(&mut self, ctx: &mut Ctx, addr: u32) -> Result<u32, Trap> {
        self.read(ctx, addr, AccessSize::Word)
    }

    pub(crate) fn write_u32(&mut self, ctx: &mut Ctx, addr: u32, value: u32) -> Exec {
        self.write(ctx, addr, AccessSize::Word, value)
    }

    fn fetch16(&mut self, ctx: &mut Ctx, addr: u32) -> Result<u32, Trap> {
        if ctx.sys.mpu_on {
            self.check_mpu(ctx, addr, 2, MpuAccess::Execute)?;
        } else if addr >= 0x4000_0000 && !executable_by_default(addr) {
            return Err(Trap::Fault(Fault::InstructionAccess { addr }));
        }
        ctx.bus
            .read(addr, AccessSize::Half)
            .map_err(|_| Trap::Fault(Fault::InstructionBus { addr }))
    }

    // ---------------------------------------------------------- execution

    /// Execute one instruction at `self.pc`.
    fn step(&mut self, ctx: &mut Ctx) -> Exec {
        let pc = self.pc;
        if !self.t {
            return Err(Fault::InvState.into());
        }
        let hw1 = self.fetch16(ctx, pc)?;
        let wide = hw1 >> 11 >= 0b11101;
        let hw2 = if wide {
            self.fetch16(ctx, pc.wrapping_add(2))?
        } else {
            0
        };
        self.next_pc = pc.wrapping_add(if wide { 4 } else { 2 });
        self.cyc = 1;
        self.it_written = false;
        self.unpriv = false;

        let in_it = self.in_it_block();
        if !in_it || self.cond_passed((self.it >> 4) as u32) {
            if wide {
                self.exec32(ctx, hw1, hw2)?;
            } else {
                self.exec16(ctx, hw1)?;
            }
        }
        if in_it && !self.it_written {
            self.it = if self.it & 0x7 == 0 {
                0
            } else {
                (self.it & 0xE0) | ((self.it << 1) & 0x1F)
            };
        }
        self.pc = self.next_pc;
        Ok(())
    }

    /// Busy-wait elision. At a taken backward branch, compare the state with
    /// the previous visit of the same loop head. If nothing changed — same
    /// registers, flags and masks, no store and no FP instruction in
    /// between — the next iteration is identical, and so is every one after
    /// it until something outside the loop changes: an interrupt, a
    /// peripheral event (the machine's deadline, `end`) or the SysTick
    /// counter. Skip whole iterations up to that point. This is what makes
    /// `HAL_Delay()` and flag-polling loops cheap; their observable
    /// behaviour (including when they exit) is unchanged.
    fn watch_loop(&mut self, ctx: &mut Ctx, end: Cycles) {
        // A DWT comparator traces data accesses: every iteration's reads
        // must be reported, so none is skipped.
        if ctx.sys.trace_data {
            return;
        }
        let mut r = [0u32; 15];
        r.copy_from_slice(&self.r[..15]);
        let state = LoopState {
            head: self.pc,
            r,
            psr: self.apsr() | self.it as u32,
            masks: [self.primask, self.basepri, self.faultmask, self.control],
            fpscr: self.fpscr,
        };
        let now = ctx.sys.cycles;
        let slot = self
            .loop_watch
            .iter()
            .position(|w| w.as_ref().is_some_and(|w| w.state.head == state.head));
        if let Some(w) = slot.and_then(|i| self.loop_watch[i].as_ref()) {
            // `epoch` changes whenever something outside the CPU changed
            // (SysTick wrapped, an interrupt became pending): an iteration
            // that straddles such a change may still be about to see it.
            let steady = w.state == state
                && w.stores == self.stores
                && w.fp_ops == self.fp_ops
                && w.epoch == ctx.sys.epoch
                && w.time_reads == ctx.sys.time_reads;
            let period = now - w.cycle;
            if steady && period > 0 && !Self::has_pending(ctx.sys) {
                let mut limit = end;
                if let Some(dt) = ctx.sys.next_change_in() {
                    limit = limit.min(now + dt);
                }
                if limit > now {
                    let n = (limit - now) / period;
                    if n > 0 {
                        ctx.sys.advance(n * period);
                    }
                }
            }
        }
        let watch = LoopWatch {
            state,
            cycle: ctx.sys.cycles,
            stores: self.stores,
            fp_ops: self.fp_ops,
            epoch: ctx.sys.epoch,
            time_reads: ctx.sys.time_reads,
        };
        let i = slot.unwrap_or_else(|| {
            let i = self.loop_watch_next;
            self.loop_watch_next = (i + 1) % self.loop_watch.len();
            i
        });
        self.loop_watch[i] = Some(watch);
    }

    /// Take exception `number`, resuming later at `self.pc`.
    fn take_exception(&mut self, ctx: &mut Ctx, number: u16) -> Result<(), Lockup> {
        let mut regs = self.registers();
        let ret = self.pc;
        ctx.sys.exception_entry(&mut regs, ctx.bus, number, ret)?;
        self.set_registers(&regs);
        self.loop_watch = Default::default();
        self.exclusive = None;
        self.event = true;
        self.sleeping = false;
        Ok(())
    }

    fn do_exception_return(&mut self, ctx: &mut Ctx, value: u32) -> Result<(), Fault> {
        let mut regs = self.registers();
        ctx.sys.exception_return(&mut regs, ctx.bus, value)?;
        self.set_registers(&regs);
        self.loop_watch = Default::default();
        self.exclusive = None;
        self.event = true;
        // SLEEPONEXIT: go back to sleep when returning to Thread mode.
        if self.ipsr == 0 && ctx.sys.scr & 0b10 != 0 {
            self.sleeping = true;
            ctx.sys.deep_sleep = ctx.sys.deep_sleep_selected();
        }
        Ok(())
    }

    /// Handle a synchronous fault at `self.pc` (the faulting instruction).
    fn fault(&mut self, ctx: &mut Ctx, fault: Fault) -> Result<(), Lockup> {
        let regs = self.registers();
        let n = ctx.sys.raise_fault(fault, &regs)?;
        self.take_exception(ctx, n)
    }

    #[inline]
    fn has_pending(sys: &CortexM) -> bool {
        sys.any_pending()
    }
}

impl CpuBackend for ArmV7M {
    fn name(&self) -> &'static str {
        "rust"
    }

    fn reset(&mut self, bus: &mut dyn Bus, sys: &mut CortexM) -> Result<(), BusError> {
        sys.reset();
        let msp = bus.read(sys.vtor, AccessSize::Word)?;
        let reset_vector = bus.read(sys.vtor + 4, AccessSize::Word)?;
        // Debugger state survives a reset of the core.
        let bps = std::mem::take(&mut self.breakpoints);
        let wps = std::mem::take(&mut self.watchpoints);
        *self = Self::new();
        self.breakpoints = bps;
        self.watchpoints = wps;
        self.r[13] = msp & !3;
        self.r[14] = 0xFFFF_FFFF;
        self.pc = reset_vector & !1;
        self.t = reset_vector & 1 != 0;
        Ok(())
    }

    fn run(&mut self, bus: &mut dyn Bus, sys: &mut CortexM, max_cycles: Cycles) -> RunResult {
        let start = sys.cycles;
        let end = start.saturating_add(max_cycles);
        let mut ctx = Ctx { bus, sys };
        // Peripheral events may have happened since the last call.
        self.loop_watch = Default::default();
        let result = |ctx: &Ctx, stop| RunResult {
            cycles: ctx.sys.cycles - start,
            stop,
        };

        loop {
            // A watchpoint hit by the last instruction (or exception entry).
            if let Some((addr, write)) = self.watch_hit.take() {
                return result(&ctx, StopReason::Watchpoint { addr, write });
            }
            if ctx.sys.cycles >= end {
                return result(&ctx, StopReason::BudgetExhausted);
            }

            // Deep sleep: the machine restores the clocks before the core
            // goes on.
            if self.sleeping && ctx.sys.deep_sleep {
                ctx.sys.trace.pc = None;
                let regs = self.registers();
                let woken = Self::has_pending(ctx.sys)
                    && (ctx.sys.exception_to_take(&regs).is_some()
                        || ctx.sys.wakeup_pending(&regs));
                let event = ctx.sys.take_event();
                if event && self.sleep_wfe {
                    self.sleeping = false;
                } else {
                    self.event |= event;
                }
                if woken || !self.sleeping {
                    ctx.sys.deep_sleep = false;
                    return result(&ctx, StopReason::Yield);
                }
                return result(&ctx, StopReason::Sleeping);
            }

            // Exceptions are taken at instruction boundaries.
            if Self::has_pending(ctx.sys) {
                let regs = self.registers();
                if let Some(n) = ctx.sys.exception_to_take(&regs) {
                    if self.take_exception(&mut ctx, n).is_err() {
                        return result(&ctx, StopReason::Lockup { pc: self.pc });
                    }
                    ctx.sys.advance(EXCEPTION_ENTRY_CYCLES);
                    continue;
                }
                if self.sleeping && ctx.sys.wakeup_pending(&regs) {
                    self.sleeping = false;
                }
            }

            if self.sleeping && ctx.sys.take_event() {
                if self.sleep_wfe {
                    self.sleeping = false;
                    continue;
                }
                self.event = true; // WFI ignores it; a later WFE will not
            }

            if self.sleeping {
                ctx.sys.trace.pc = None; // PC samples while asleep
                match ctx.sys.next_event_in() {
                    Some(dt) => {
                        ctx.sys.advance(dt.min(end - ctx.sys.cycles));
                        continue;
                    }
                    None => return result(&ctx, StopReason::Sleeping),
                }
            }

            if self.breakpoints.contains(&self.pc) && self.resume_from_bp != Some(self.pc) {
                self.resume_from_bp = Some(self.pc);
                return result(&ctx, StopReason::Breakpoint(self.pc));
            }
            self.past_bkpt = self.resume_from_bp.take() == Some(self.pc);

            ctx.bus.set_time(ctx.sys.cycles);
            ctx.sys.trace.pc = Some(self.pc);
            self.svc = false;
            self.exc_return = None;
            self.periph_touched = false;
            self.self_loop = false;
            self.back_branch = false;
            let step = self.step(&mut ctx);
            // Peripheral state may have changed: forward IRQ lines at once so
            // an interrupt the instruction enabled is taken before the next.
            if self.periph_touched && ctx.bus.poll(ctx.sys) {
                if step.is_ok() {
                    ctx.sys.advance(self.cyc);
                }
                return result(&ctx, StopReason::Yield);
            }
            match step {
                Ok(()) => {
                    ctx.sys.advance(self.cyc);
                    if ctx.sys.reset_requested {
                        return result(&ctx, StopReason::ResetRequested);
                    }
                    if self.self_loop && !self.in_it_block() {
                        // `b .`: nothing changes until an interrupt arrives.
                        let regs = self.registers();
                        if ctx.sys.execution_priority(&regs) <= 0 {
                            return result(&ctx, StopReason::Halted { pc: self.pc });
                        }
                        // Interruptible idle loop: sleep like WFI so time
                        // fast-forwards instead of spinning.
                        self.sleeping = true;
                        self.sleep_wfe = false;
                    } else if self.back_branch && !self.in_it_block() {
                        self.watch_loop(&mut ctx, end);
                    }
                    if self.svc {
                        let regs = self.registers();
                        let taken = ctx
                            .sys
                            .svc(&regs)
                            .and_then(|n| self.take_exception(&mut ctx, n));
                        if taken.is_err() {
                            return result(&ctx, StopReason::Lockup { pc: self.pc });
                        }
                        ctx.sys.advance(EXCEPTION_ENTRY_CYCLES);
                    }
                    if let Some(value) = self.exc_return {
                        if let Err(f) = self.do_exception_return(&mut ctx, value) {
                            if self.fault(&mut ctx, f).is_err() {
                                return result(&ctx, StopReason::Lockup { pc: self.pc });
                            }
                        }
                        ctx.sys.advance(EXCEPTION_ENTRY_CYCLES - 2);
                    }
                }
                Err(Trap::Fault(f)) => {
                    ctx.sys.advance(self.cyc);
                    if self.fault(&mut ctx, f).is_err() {
                        return result(&ctx, StopReason::Lockup { pc: self.pc });
                    }
                    ctx.sys.advance(EXCEPTION_ENTRY_CYCLES);
                }
                Err(Trap::Halt) => {
                    // As with the ST-LINK attached: the core halts on the
                    // instruction; running on goes past it.
                    self.resume_from_bp = Some(self.pc);
                    return result(&ctx, StopReason::Breakpoint(self.pc));
                }
                Err(Trap::Unimplemented(opcode)) => {
                    return result(
                        &ctx,
                        StopReason::Unimplemented {
                            pc: self.pc,
                            opcode,
                        },
                    );
                }
            }
        }
    }

    fn registers(&self) -> Registers {
        let mut r = self.r;
        r[15] = self.pc;
        Registers {
            r,
            xpsr: self.xpsr(),
            msp: self.msp(),
            psp: self.psp(),
            primask: self.primask,
            basepri: self.basepri,
            faultmask: self.faultmask,
            control: self.control,
            s: self.s,
            fpscr: self.fpscr,
        }
    }

    fn set_registers(&mut self, regs: &Registers) {
        self.r = regs.r;
        self.pc = regs.r[15] & !1;
        self.set_apsr(regs.xpsr);
        self.ipsr = (regs.xpsr & psr::IPSR_MASK) as u16;
        self.t = regs.xpsr & psr::T != 0;
        self.it = psr::it(regs.xpsr);
        self.primask = regs.primask & 1;
        self.basepri = regs.basepri & 0xFF;
        self.faultmask = regs.faultmask & 1;
        self.control = regs.control & 0b111;
        self.s = regs.s;
        self.fpscr = regs.fpscr;
        // r[13] is authoritative for the active bank.
        if self.psp_active() {
            self.other_sp = regs.msp;
        } else {
            self.other_sp = regs.psp;
        }
    }

    fn add_breakpoint(&mut self, addr: u32) {
        self.breakpoints.insert(addr & !1);
    }

    fn remove_breakpoint(&mut self, addr: u32) {
        self.breakpoints.remove(&(addr & !1));
    }

    fn set_watchpoints(&mut self, watchpoints: &[Watchpoint]) {
        self.watchpoints = watchpoints.to_vec();
        self.watch_hit = None;
    }
}

/// Exception number names for diagnostics.
pub fn exception_name(n: u16) -> String {
    exc::name(n)
}

#[cfg(test)]
mod tests {
    use super::*;
    use simucleo_core::bus::Memory;

    struct Ram(Memory);
    impl Bus for Ram {
        fn read(&mut self, a: u32, s: AccessSize) -> Result<u32, BusError> {
            self.0.read(a, s)
        }
        fn write(&mut self, a: u32, s: AccessSize, v: u32) -> Result<(), BusError> {
            self.0.write(a, s, v)
        }
    }

    /// RAM at 0 with the vector table (every handler is `b .` at 0x200),
    /// `code` at 0x100, SP 0x1000.
    fn machine(code: &[u16]) -> (ArmV7M, Ram, CortexM) {
        let mut bus = Ram(Memory::new(0, 0x2000, true));
        bus.write(0, AccessSize::Word, 0x1000).unwrap();
        bus.write(4, AccessSize::Word, 0x101).unwrap();
        for n in 2..16 {
            bus.write(4 * n, AccessSize::Word, 0x201).unwrap();
        }
        bus.write(0x200, AccessSize::Half, 0xE7FE).unwrap();
        for (i, h) in code.iter().enumerate() {
            bus.write(0x100 + 2 * i as u32, AccessSize::Half, *h as u32)
                .unwrap();
        }
        let (mut cpu, mut sys) = (ArmV7M::new(), CortexM::new());
        cpu.reset(&mut bus, &mut sys).unwrap();
        sys.vtor = 0;
        (cpu, bus, sys)
    }

    #[test]
    fn bkpt_halts_and_running_on_goes_past_it() {
        // bkpt 0; movs r0, #7; bkpt 1; b .
        let (mut cpu, mut bus, mut sys) = machine(&[0xBE00, 0x2007, 0xBE01, 0xE7FE]);
        let r = cpu.run(&mut bus, &mut sys, 100);
        assert_eq!(r.stop, StopReason::Breakpoint(0x100));
        let r = cpu.run(&mut bus, &mut sys, 100);
        assert_eq!(r.stop, StopReason::Breakpoint(0x104));
        assert_eq!(cpu.r[0], 7);
    }

    #[test]
    fn vmov_scalar_reaches_both_halves_of_a_double_register() {
        // vmov.32 d1[1], r0; vmov.32 d1[0], r1; vmov.32 r2, d1[1]; bkpt
        let (mut cpu, mut bus, mut sys) =
            machine(&[0xEE21, 0x0B10, 0xEE01, 0x1B10, 0xEE31, 0x2B10, 0xBE00]);
        sys.cpacr = 0xF << 20;
        (cpu.r[0], cpu.r[1]) = (0x1234_5678, 0x9ABC_DEF0);
        cpu.run(&mut bus, &mut sys, 100);
        assert_eq!(cpu.s[2..4], [0x9ABC_DEF0, 0x1234_5678]);
        assert_eq!(cpu.r[2], 0x1234_5678);
    }

    /// Region 0: the first 4 KB for all; region 1: 0x1000–0x1FFF read-only
    /// for unprivileged code and not executable.
    fn guarded(code: &[u16]) -> (ArmV7M, Ram, CortexM) {
        let (cpu, bus, mut sys) = machine(code);
        for (a, v) in [
            (0xE000_ED9C, 0x10),
            (0xE000_EDA0, 3 << 24 | 11 << 1 | 1),
            (0xE000_ED9C, 0x1011),
            (0xE000_EDA0, 1 << 28 | 2 << 24 | 11 << 1 | 1),
            (0xE000_ED94, 1),
        ] {
            sys.write(a, AccessSize::Word, v).unwrap();
        }
        sys.shcsr_enables = 1 << 16;
        (cpu, bus, sys)
    }

    #[test]
    fn the_mpu_stops_unprivileged_stores_and_code_in_data() {
        // str r1, [r0]; strt r1, [r0]
        let code = [0x6001, 0xF840, 0x1E00];
        let (mut cpu, mut bus, mut sys) = guarded(&code);
        (cpu.r[0], cpu.r[1]) = (0x1100, 0x55);
        cpu.run(&mut bus, &mut sys, 60);
        assert_eq!(bus.read(0x1100, AccessSize::Word), Ok(0x55), "privileged");
        assert_eq!(cpu.ipsr, exc::MEM_MANAGE, "STRT is not");
        assert_eq!((sys.cfsr, sys.mmfar), (0x82, 0x1100));
        // The same store by unprivileged code.
        let (mut cpu, mut bus, mut sys) = guarded(&code);
        cpu.write_control(control::NPRIV);
        cpu.r[0] = 0x1100;
        cpu.run(&mut bus, &mut sys, 60);
        assert_eq!((cpu.ipsr, sys.cfsr), (exc::MEM_MANAGE, 0x82));
        // bx r0, into the region that is not executable.
        let (mut cpu, mut bus, mut sys) = guarded(&[0x4700]);
        cpu.r[0] = 0x1101;
        cpu.run(&mut bus, &mut sys, 60);
        assert_eq!((cpu.ipsr, sys.cfsr), (exc::MEM_MANAGE, 1));
    }

    #[test]
    fn unprivileged_code_cannot_reach_the_system_control_space() {
        // ldr r1, [r0]
        let (mut cpu, mut bus, mut sys) = machine(&[0x6801]);
        cpu.write_control(control::NPRIV);
        cpu.r[0] = 0xE000_E010;
        cpu.run(&mut bus, &mut sys, 60);
        assert_eq!(cpu.ipsr, exc::HARD_FAULT);
        assert_eq!((sys.cfsr, sys.bfar), (0x8200, 0xE000_E010));
    }
}
