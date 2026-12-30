# Test firmware

Example firmware that the simulator must run, built with `arm-none-eabi-gcc`.
CI builds every project here and runs it through `simucleo` as a regression test.

| Project | Kind | Exercises | Milestone |
|---|---|---|---|
| `bare-blinky` | bare-metal (register access) | reset, vector table, GPIO, busy-wait loop | M0 ✅ |
| `exceptions` | bare-metal self test | SysTick, WFI, SVC, PendSV, BASEPRI, nesting, tail-chaining, PSP, FP frames, faults, FreeRTOS-style context switch | M0 ✅ |
| `difftest` | lock-step vs Unicorn (5 optimisation levels) | integer, 64-bit, division, bit ops, TBB/TBH, block copies, DSP, single/half precision FP, exclusives, IT blocks | M0 ✅ |
| `hal-blinky` | CubeMX HAL (`make variants`) | PLL to 84 MHz from HSI or HSE bypass, `HAL_Delay`, GPIO, B1 button; `hse-crystal` variant ends in `Error_Handler` (no crystal on the Nucleo) | M1 ✅ |
| `hal-uart-printf` | CubeMX HAL | `printf` over USART2 (virtual COM port), interrupt-driven echo | M1 ✅ |
| `hal-button-exti` | CubeMX HAL | B1 and a button on D2 → EXTI interrupts (WFI between presses), LD2 and an LED on D7 | M3 ✅ |
| `hal-pwm-led` | CubeMX HAL | TIM2/TIM3 PWM at 1 kHz: LD2 breathes, RGB LED on D3/D5/D6 | M3 ✅ |
| `hal-buzzer-melody` | CubeMX HAL | TIM1 (advanced, MOE) PWM melody on a passive buzzer on D8 | M3 ✅ |
| `hal-adc-servo` | CubeMX HAL | ADC1 (pot, LDR divider, TMP36, internal temperature, VREFINT) → servo on TIM3 50 Hz, DC motor PWM | M5 ✅ |
| `hal-i2c-oled` | CubeMX HAL | I2C1 at 100 kHz: bus scan (`IsDeviceReady`), SSD1306 OLED frame buffer, DS3231 RTC read/write (`Mem_Read/Write`), AHT20 measurement | M6 ✅ |
| `hal-spi-sd-logger` | CubeMX HAL + FatFs | SPI1 SD card driver (SPI-mode init, block read/write), `f_mkfs` on a blank card, CSV log with RTC time stamps, SPI OLED sharing the bus, I2C sensors | M6 ✅ |
| `hal-sdio-fatfs` | CubeMX HAL + FatFs | SDIO at 24 MHz on four data lines, DMA2 with peripheral flow control, FatFs on `HAL_SD`, write and read speed | ✅ |
| `hal-i2s-speaker` | CubeMX HAL | I2S3 as a master transmitter at 48 kHz, circular DMA in two halves, PLLI2S, a melody from a wave table on a MAX98357A amplifier | ✅ |
| `hal-i2s-mic` | CubeMX HAL | I2S2 as a master receiver at 16 kHz, 24 bits, circular DMA; loudness (dB SPL) and pitch from an INMP441 microphone | ✅ |
| `hal-usb-cdc` | CubeMX HAL | USB OTG FS as a device on `HAL_PCD`: descriptors, control requests and bulk endpoints of a CDC-ACM serial port, written in `main.c` | ✅ |
| `hal-usb-host-keyboard` | CubeMX HAL | USB OTG FS as a host on `HAL_HCD`: port reset, enumeration, HID boot protocol, interrupt transfers, Caps Lock LED | ✅ |
| `hal-imu-matrix` | CubeMX HAL | I2C1 `Mem_Read` burst from an MPU-6050 (wake-up, ranges), roll/pitch from gravity, MAX7219 8×8 matrix on SPI1 with a GPIO CS; a second MAX7219 chained on DOUT shows \|a\| as a bar (two frames per CS) | M13 ✅, M15 ✅ |
| `hal-timer-sync` | CubeMX HAL | timers linked in hardware: TIM2 in external clock mode 2 (ETR) gated by TIM4's 100 ms one pulse (TRGO = enable) measures the frequency of TIM3's PWM; TIM1 in trigger mode (TI2FP2) gives a 500 ms one pulse on CH1 per button press | ✅ |
| `hal-adc-timer` | CubeMX HAL | ADC1 started by TIM3's update (EXTSEL = TIM3_TRGO) with a circular DMA: blocks of 100 samples of a pot at exactly 1000, 5000 or 200 Hz (B1), independent of the main loop | ✅ |
| `hal-adc-injected` | CubeMX HAL | injected conversions (JEXTSEL = TIM3_CC4) in the middle of a PWM pulse, interrupting regular conversions that meet it by chance; a pot sets the duty cycle | ✅ |
| `hal-i2c-oled-dma` | CubeMX HAL | I2C1 with DMA (`HAL_I2C_Mem_Write_DMA`/`Mem_Read_DMA`): SSD1306 frames and DS3231 reads while the CPU sleeps; B1 compares with polling | ✅ |
| `hal-spi-slave` | CubeMX HAL | SPI2 in slave mode (hardware NSS, `HAL_SPI_TransmitReceive_IT`) answers SPI1 over four jumpers, CRC-8 on both sides; B1 gives the slave a wrong polynomial | ✅ |
| `hal-i2c-slave` | CubeMX HAL | I2C3 as a register device at 0x42 (`HAL_I2C_EnableListen_IT`, `Slave_Seq_Receive/Transmit_IT`) that I2C1 reads and writes with `Mem_Read/Write` | ✅ |
| `hal-i2c-interrupts` | CubeMX HAL | DS3231 alarm 1 on its SQW pin (EXTI3) every 5 s, MPU-6050 data-ready INT (EXTI10) and accelerometer FIFO read 25 samples at a time; the MCU sleeps in between | ✅ |
| `hal-rtc-calendar` | CubeMX HAL | the RTC on the LSE: calendar set once (backup register), wake-up timer every second, alarm A at second 10, timestamp of B1 | ✅ |
| `hal-low-power` | CubeMX HAL | Stop mode woken by the RTC wake-up timer or B1 (clock tree set up again), then Standby mode, which starts from the reset vector; the backup registers count | ✅ |
| `hal-wwdg` | CubeMX HAL | window watchdog refreshed inside its window; B1 is by turns too late and too early; the early wake-up interrupt saves a record with its CRC-32 in backup registers | ✅ |
| `hal-ir-remote` | CubeMX HAL | TIM2_CH2 input capture of falling edges at 1 µs: NEC leader, bits, check bytes and repeat codes; LD2 blinks the digit | M13 ✅ |
| `hal-onewire-multi` | CubeMX HAL | three DS18B20 on one open-drain line: SEARCH ROM enumeration (bit/complement/direction triplets), MATCH ROM per sensor, SKIP ROM + CONVERT T for all, CRC8 | M17 ✅ |
| `hal-bluetooth-led` | CubeMX HAL | HC-05 on USART1 (PA9/PA10, 9600 baud), interrupt-driven line reception, phone commands switch LD2, STATE pin on D7 | M17 ✅ |
| `hal-relay` | CubeMX HAL | EXTI buttons (D4, B1) toggle an active-low 5 V relay module on D7 whose COM–NO contact switches an LED on 5 V | M17 ✅ |
| `hal-servos-multi` | CubeMX HAL | three servos on TIM3 CH1/CH2 and TIM1 CH1 (MOE), 50 Hz, phase-shifted sweeps | M17 ✅ |
| `hal-shift-register` | CubeMX HAL | 74HC595 on SPI1 (SCK → SHCP, MOSI → DS) with a GPIO latch on STCP: a Knight Rider on eight LEDs | M19 ✅ |
| `hal-tm1637-clock` | CubeMX HAL | TM1637 4-digit display bit-banged on open-drain GPIO with DWT µs delays: START/STOP, LSB-first bytes, ACK read back, colon, brightness on B1 | M19 ✅ |
| `hal-joystick-oled` | CubeMX HAL | KY-023 joystick on ADC1 IN0/IN1 (polled) and a pulled-up switch; a dot on an SSD1306 I2C OLED | M19 ✅ |
| `hal-pir-alarm` | CubeMX HAL | HC-SR501 PIR on EXTI8 (both edges): LED and VCP log with the hold time | M19 ✅ |
| `hal-bmp280` | CubeMX HAL | BMP280 on I2C1: chip id, soft reset, trimming registers, forced mode with status polling, Bosch integer compensation, altitude | M19 ✅ |
| `hal-bme280` | CubeMX HAL | BME280 on SPI1 (CSB on D10) in normal mode: humidity trimming and compensation, burst read of one measurement, IIR filter off / 16 by B1 | ✅ |
| `hal-tm1637-keys` | CubeMX HAL | TM1637 module with six digits and 16 keys: command 0x42 reads the key scan (bidirectional DIO), the keys type a number into the display | ✅ |
| `hal-shift-input` | CubeMX HAL | 74HC165 on SPI1 (SCK → CP, Q7 → MISO, no MOSI) with PL on a GPIO: four debounced buttons and a wired board number, eight inputs on three pins | ✅ |
| `hal-rfid-rc522` | CubeMX HAL | RC522 (MFRC522) RFID reader on SPI1 with GPIO NSS and RST: register reads/writes and FIFO bursts, Transceive with StartSend and the TAuto timeout, REQA/WUPA, anticollision + SELECT over two cascade levels, CRC_A by CalcCRC, MFAuthent, MIFARE READ and two-step WRITE with 4-bit ACKs, HALT + StopCrypto1, card removal by WUPA | M35 ✅ |
| `hal-bootloader` | CubeMX HAL | bootloader in sectors 0–1 (own linker script, 32 KB): reset cause from RCC_CSR, USART2 RX interrupt ring buffer and WFI, menu, XMODEM-CRC (128/1K blocks, NAK/retry, CAN) into slot B, image check (magic, size, CRC-32, SP, reset vector), backup to slot C, install to slot A with `HAL_FLASHEx_Erase_IT`/`HAL_FLASH_Program`, append-only boot metadata in sector 2, trial boots under the IWDG and rollback after 3, VTOR/MSP jump; see [docs/bootloader.md](../docs/bootloader.md) | M37 |
| `iap-app` | CubeMX HAL (`make` builds all three) | images for `hal-bootloader`, linked for slot A (0x08020000) with an image header after the vector table, completed by `mkimage.py`: `iap-app-v1.bin` (LD2 1 Hz), `-v2` (4 Hz) confirm themselves and feed the IWDG; `-bad` hangs → watchdog resets → rollback; `b` resets into the bootloader | M37 |
| `hal-neopixel-chain` | CubeMX HAL | TIM3 PWM + DMA into a 12-LED ring whose DOUT feeds an 8-LED strip: one 20-LED frame | M19 ✅ |
| `hal-stepper-a4988` | CubeMX HAL | NEMA17 on an A4988: TIM2 PWM STEP pulses with an acceleration ramp in the CC interrupt, 1/8 steps via MS1–MS3, DIR turns back every revolution; B1 switches the driver off (EN) | M21 ✅ |
| `hal-stepper-l298n` | CubeMX HAL | NEMA17 on an L298N: half-step sequence on IN1–IN4 written at once through BSRR from a TIM4 interrupt, ENA/ENB 80 % PWM on TIM3 | M21 ✅ |
| `hal-esc-bldc` | CubeMX HAL | Hobby ESC + brushless motor: 50 Hz servo pulses on TIM3, the arming sequence, throttle from a pot on ADC1; B1 stops the signal (failsafe) | M21 ✅ |
| `hal-bldc-hall` | CubeMX HAL | BLDC with hall sensors: EXTI on both edges of the three halls, six-step commutation of a 3-phase bridge through six GPIO pins written at once via BSRR; B1 swaps two halls (it stalls) | M21 ✅ |
| `hal-bldc-pwm` | CubeMX HAL | The same BLDC on TIM1 complementary PWM: CH1–CH3 + CH1N–CH3N at 20 kHz with 500 ns dead time (`HAL_TIMEx_ConfigBreakDeadTime`, OSSR/OSSI), CCPC-preloaded steps switched by a software COM event from the hall EXTI, duty from a pot on ADC1; B1 breaks (EGR.BG → BIF, IRQ 24) and resumes (MOE) | M23 ✅ |
| `hal-bldc-hall-timer` | CubeMX HAL | The same bridge with the timer hall interface: TIM2 takes the XOR of the halls (TI1S), captures the sector time and resets; its OC2REF (TRGO) is TIM1's COM event (CCUS, ITR1), so the switches change at an exact time; pot on A1 | ✅ |
| `hal-bldc-sensorless` | CubeMX HAL | Sensorless BLDC (no halls): TIM1 center-aligned mode 1 at 20 kHz with complementary outputs and 500 ns dead time, RCR = 1 so the update interrupt comes once per period at the underflow (the middle of the on-time); there it reads the floating phase (10 k/2.2 k dividers on A1/A2/A4) and a virtual neutral (three 10 k on A5) on ADC1 in turn. Align 500 ms, open-loop ramp by TIM2 one-pulse, then closed loop: commutation 30° after each back-EMF zero crossing (TIM2 delay, TIM5 as a µs clock), the pot on A0 sets the duty; sleeps in WFI between interrupts; prints state (align/ramp/closed), duty, rpm and the crossings | M28 ✅ |
| `freertos-two-tasks` | CubeMX + FreeRTOS (CMSIS-RTOS v2) | Blink/Count/Button/Flags threads, mutex, B1 EXTI → semaphore → thread flags; SVC/PendSV/SysTick, PSP, BASEPRI, HAL tick on TIM11 | M4 ✅ |
| `freertos-queue-uart` | CubeMX + FreeRTOS (CMSIS-RTOS v2) | UART RX ISR → message queue → echo task; producer/consumer queue; heap and stack statistics | M4 ✅ |
| `app-keypad-lock` | CubeMX HAL + kit | Keypad door lock: A 4-digit code opens a solenoid lock. The code survives a power cut. | M40 ✅ |
| `app-rfid-lock` | CubeMX HAL + kit | Card door lock: A registered card opens the door for 3 seconds; unknown cards are refused. | M40 ✅ |
| `app-door-alarm` | CubeMX HAL + kit | Door burglar alarm: Arm it when you leave: an opened door sets off the siren. A first state machine. | M40 ✅ |
| `app-motion-light` | CubeMX HAL + kit | Entrance light: When someone comes in the dark, the light fades on, and off again after 5 s. | M40 ✅ |
| `app-auto-curtain` | CubeMX HAL + kit | Automatic curtain: Closes the curtain in strong sun and opens it when it gets darker. | M40 ✅ |
| `app-smart-plug` | CubeMX HAL + kit | Energy-measuring smart plug: Measures the current and energy of a device and cuts it off above a limit. | M40 ✅ |
| `app-gas-alarm` | CubeMX HAL + kit | Gas alarm with ventilation: A small leak starts the fan; a dangerous one sounds the alarm. | M40 ✅ |
| `app-fire-alarm` | CubeMX HAL + kit | Fire detector: Judges by flame and heat together, for fewer false alarms. | M40 ✅ |
| `app-leak-guard` | CubeMX HAL + kit | Water leak guard: Closes the water valve and warns when the floor under the washing machine gets wet. | M40 ✅ |
| `app-remote-fan` | CubeMX HAL + kit | Fan with remote control: An infrared remote sets the speed and an off timer. | M40 ✅ |
| `app-clap-lamp` | CubeMX HAL + kit | Clap switch: Two claps switch the lamp on, two more switch it off. | M40 ✅ |
| `app-bluetooth-home` | CubeMX HAL + kit | Home control from a phone: Text from a phone moves a lamp, a fan and a blind. | M40 ✅ |
| `app-mood-lamp` | CubeMX HAL + kit | Mood lamp with a dial: A NeoPixel lamp: a dial chooses colour, brightness and pattern. | M40 ✅ |
| `app-sunrise-alarm` | CubeMX HAL + kit | Sunrise alarm clock: The lamp brightens like a sunrise before the alarm rings. | M40 ✅ |
| `app-doorbell` | CubeMX HAL + kit | Doorbell with a visitor log: Rings, and notes down when each visitor came. | M40 ✅ |
| `app-weather-station` | CubeMX HAL + kit | Room climate station: Measures temperature, humidity and light and rates the comfort. | M40 ✅ |
| `app-garage-door` | CubeMX HAL + kit | Safe garage door: One button opens and closes it; if something is in the way, it opens again. | M40 ✅ |
| `app-pet-feeder` | CubeMX HAL + kit | Automatic pet feeder: Weighs the bowl while pouring and gives just the right amount. | M40 ✅ |
| `app-humidifier` | CubeMX HAL + kit | Humidifier control: Keeps the humidity near a target and works out the dew point. | M40 ✅ |
| `app-pomodoro` | CubeMX HAL + kit | Study timer: A Pomodoro timer: focus and rest in turn. | M40 ✅ |
| `app-kitchen-timer` | CubeMX HAL + kit | Kitchen timer: Turn the dial to set the time, press to start. | M40 ✅ |
| `app-kitchen-scale` | CubeMX HAL + kit | Kitchen scale: A scale with tare and conversion to ml of milk or oil. | M40 ✅ |
| `app-dday-clock` | CubeMX HAL + kit | D-day clock: Shows how many days are left until an exam or New Year. | M40 ✅ |
| `app-desk-lamp` | CubeMX HAL + kit | Self-adjusting desk lamp: The darker the room, the brighter the lamp: always 500 lx on the desk. | M40 ✅ |
| `app-posture-coach` | CubeMX HAL + kit | Posture coach: Warns when your face stays too close to the screen. | M40 ✅ |
| `app-pill-box` | CubeMX HAL + kit | Pill box reminder: Reminds you to take your pills until the lid is opened. | M40 ✅ |
| `app-parking-lot` | CubeMX HAL + kit | Car park barrier: Counts cars in and out, shows the free places and opens the barrier. | M40 ✅ |
| `app-queue-number` | CubeMX HAL + kit | Waiting numbers: Hands out numbers, calls them in order and shows the average wait. | M40 ✅ |
| `app-people-counter` | CubeMX HAL + kit | People counter: Tells in from out by which of two sensors is covered first. | M40 ✅ |
| `app-noise-meter` | CubeMX HAL + kit | Classroom noise light: A bar of LEDs turns from green to red as the class gets loud. | M40 ✅ |
| `app-reaction-game` | CubeMX HAL + kit | Reaction duel: Whoever presses first after the light goes on wins; interrupts take the time. | M40 ✅ |
| `app-memory-game` | CubeMX HAL + kit | Memory game: Remember the order of lights and tones and repeat it. | M40 ✅ |
| `app-shake-dice` | CubeMX HAL + kit | Shake the dice: Shake the sensor and two dice roll on the OLED. | M40 ✅ |
| `app-digital-level` | CubeMX HAL + kit | Digital spirit level: Shows the tilt as a bubble and in degrees. | M40 ✅ |
| `app-fridge-guard` | CubeMX HAL + kit | Fridge door guard: Warns when the fridge is left open or gets warm. | M40 ✅ |
| `app-plant-watering` | CubeMX HAL + kit | Automatic plant watering: Waters dry soil in small portions, measuring in between. | M40 ✅ |
| `app-soil-monitor` | CubeMX HAL + kit | Plant mood display: A face on the OLED tells whether the plant is thirsty. | M40 ✅ |
| `app-smart-farm` | CubeMX HAL + kit | Mini smart farm: Looks after water, light and air at the same time. | M40 ✅ |
| `app-water-tank` | CubeMX HAL + kit | Water tank level: Fills the tank from 30 % to 80 %, and notices a failed pump. | M40 ✅ |
| `app-incubator` | CubeMX HAL + kit | Incubator with PID control: PID keeps a box at 37.5 °C and the eggs are turned. | M40 ✅ |
| `app-temp-logger` | CubeMX HAL + kit | Power-cut-proof logger: Stores temperature and humidity with the time in an EEPROM. | M40 ✅ |
| `app-robot-bluetooth` | CubeMX HAL + kit | Bluetooth robot car: Drive a robot car from a phone; it stops before obstacles by itself. | M40 ✅ |
| `app-line-follower` | CubeMX HAL + kit | First line follower: Follows a black line with three cases: left, middle, right. | M40 ✅ |
| `app-line-pid` | CubeMX HAL + kit | Line follower with PD control: Steers in proportion to its error and takes curves smoothly. | M40 ✅ |
| `app-robot-avoid` | CubeMX HAL + kit | Obstacle-avoiding robot: Drives around a room by ultrasound without bumping into things. | M40 ✅ |
| `app-wall-follower` | CubeMX HAL + kit | Wall follower: Keeps about 10 cm from the wall on its right, as a robot vacuum does. | M40 ✅ |
| `app-robot-square` | CubeMX HAL + kit | Drive a square: Counts wheel turns to drive a 40 cm square. | M40 ✅ |
| `app-robot-parking` | CubeMX HAL + kit | Parking by distance: Slows down as it nears a wall and stops 15 cm before it. | M40 ✅ |
| `app-motor-speed` | CubeMX HAL + kit | Motor speed with PID: Keeps a motor at its speed whatever the load. | M40 ✅ |
| `app-motor-position` | CubeMX HAL + kit | Motor position control: Turns a motor to an angle and holds it there. | M40 ✅ |
| `app-robot-arm` | CubeMX HAL + kit | Four-joint robot arm: An arm of four servos picks something up and moves it. | M40 ✅ |
| `app-arm-teach` | CubeMX HAL + kit | Teachable robot arm: Teach it poses with knobs and it repeats them. | M40 ✅ |
| `app-radar` | CubeMX HAL + kit | Ultrasonic radar: A servo sweeps an ultrasonic sensor and the OLED draws a radar picture. | M40 ✅ |
| `app-pan-tilt` | CubeMX HAL + kit | Joystick camera head: A joystick moves the two servos of a camera head. | M40 ✅ |
| `app-gimbal` | CubeMX HAL + kit | Levelling gimbal: When the sensor tilts, the servos turn the other way to keep a camera level. | M40 ✅ |
| `app-conveyor` | CubeMX HAL + kit | Sorting conveyor: Stops each parcel, weighs it and pushes the heavy ones off. | M40 ✅ |
| `app-elevator` | CubeMX HAL + kit | Four-floor lift: A lift that serves its calls in the direction it travels. | M40 ✅ |
| `app-quadruped` | CubeMX HAL + kit | Four-legged walk: Eight servos move diagonal legs together to walk. | M40 ✅ |
| `app-i2c-scanner` | CubeMX HAL + kit | I2C address scanner: Finds the address of everything on the I2C bus and names it. | M40 ✅ |
| `app-servo-tester` | CubeMX HAL + kit | Servo tester: Finds the centre and range of a servo before you build a robot. | M40 ✅ |
| `app-morse` | CubeMX HAL + kit | Morse code trainer: Turns Morse from a button into letters, and text into Morse. | M40 ✅ |
| `app-metronome` | CubeMX HAL + kit | Metronome: Keeps the beat for music, and can follow your tapping. | M40 ✅ |
| `app-command-shell` | CubeMX HAL + kit | Command shell: Try pins and parts from the console without writing a program. | M40 ✅ |
| `lesson-blink-2hz` | CubeMX HAL | solution to the "upload your own firmware" lesson (PA5 at 2 Hz); used only by the tests, not bundled with the site | M16 ✅ |
| `lesson-led-on` | CubeMX HAL | lesson "LED 켜기": D7 driven high once, then WFI | M32 ✅ |
| `lesson-button-poll` | CubeMX HAL | lesson "버튼 폴링": D2 with the internal pull-up read every 10 ms, the LED on D7 follows | M32 ✅ |
| `lesson-knight-rider` | CubeMX HAL | lesson "나이트라이더": four LEDs on D2–D5 from a port/pin table, 100 ms steps | M32 ✅ |
| `lesson-timer-irq` | CubeMX HAL | lesson "타이머 인터럽트": TIM2 update IRQ every 1 ms toggles D7 (100 ms) and LD2 (1 s); D6 from a HAL_Delay loop drifts | M32 ✅ |
| `lesson-ldr-nightlight` | CubeMX HAL | lesson "조도센서 자동 조명": LDR divider on A1 → TIM2_CH3 PWM on D6 with a dead zone | M32 ✅ |
| `lesson-joystick-servos` | CubeMX HAL | lesson "조이스틱 서보 2축": ADC1 IN0/IN1 → two servos on TIM3 CH1/CH2 | M32 ✅ |
| `lesson-uart-cmd` | CubeMX HAL | lesson "UART 명령 파서": interrupt-collected lines, `help`, `led on/off`, `blink <ms>`, `status` | M32 ✅ |
| `lesson-sleep-wfi` | CubeMX HAL | lesson "저전력": `HAL_PWR_EnterSLEEPMode` (WFI, tick suspended) vs busy-wait between TIM2 interrupts, sleep share timed on TIM5 | M32 ✅ |
| `lesson-scope-mystery` | CubeMX HAL | lesson "오실로스코프": four PWM signals (1/2 kHz, 25–75 %) and a 9600-baud secret on USART1 TX | M32 ✅ |
| `lesson-debug-average` | CubeMX HAL | lesson "디버거": an 8-sample average summed in a `uint8_t` (the bug to find) | M32 ✅ |
| `lesson-debug-average-fixed` | CubeMX HAL | the solution of `lesson-debug-average`; used only by the tests, not bundled with the site | M32 ✅ |
| `lesson-thermostat` | CubeMX HAL | lesson project: AHT20 + SSD1306 on I2C1, active-low relay with hysteresis, fail-safe without a sensor, B1 set point | M32 ✅ |
| `lesson-parking` | CubeMX HAL | lesson project: HC-SR04 by TIM2 input capture, three zone LEDs, TIM1 buzzer beeping by distance (non-blocking) | M32 ✅ |
| `lesson-digital-clock` | CubeMX HAL | lesson project: DS3231 time (BCD) on a bit-banged TM1637, D4 hour+ and B1 minute+ written back to the RTC | M32 ✅ |
| `editor-sdk` | prebuilt libraries for the in-browser build | not an example: hal-common's start-up, handlers, MSP, clock and newlib stubs as objects, every HAL module the examples use as `libhal.a`, newlib-nano/libm/libnosys/libgcc (thumb/v7e-m+fp/hard, no debug sections), crt objects, newlib's headers and the linker script reordered for lld. `web/scripts/editor-sdk.mjs` packs them with the HAL/CMSIS headers for the code tab, whose clang (WebAssembly) compiles only the student's files and links against these | M33 ✅ |
| `cubeide-blinky` | test fixture (STM32CubeIDE layout) | hal-blinky copied into a CubeIDE-like folder (`Core/Src`, `Core/Inc`, `Core/Startup`, `Drivers/...`, `Debug/blinky.elf`, plus unrelated files) and built from `Debug/` with DWARF paths rewritten to `C:\Users\student\STM32CubeIDE\workspace_1.16.0\blinky`; also zipped (`build/blinky.zip`). Used by the folder/zip upload tests, not bundled with the site | M39 ✅ |

```sh
for d in bare-blinky exceptions difftest hal-uart-printf hal-button-exti hal-pwm-led hal-buzzer-melody hal-adc-servo hal-i2c-oled hal-spi-sd-logger hal-sdio-fatfs hal-i2s-speaker hal-i2s-mic hal-usb-cdc hal-usb-host-keyboard hal-neopixel-dma hal-dht-capture hal-timer-sync hal-adc-timer hal-adc-injected hal-i2c-oled-dma hal-spi-slave hal-i2c-slave hal-i2c-interrupts hal-bldc-hall-timer hal-rtc-calendar hal-low-power hal-wwdg hal-7seg-keypad hal-encoder-stepper-lcd hal-sonar-onewire hal-imu-matrix hal-ir-remote hal-onewire-multi hal-bluetooth-led hal-relay hal-servos-multi hal-shift-register hal-tm1637-clock hal-joystick-oled hal-pir-alarm hal-bmp280 hal-bme280 hal-tm1637-keys hal-shift-input hal-neopixel-chain hal-stepper-a4988 hal-stepper-l298n hal-esc-bldc hal-bldc-hall hal-bldc-pwm hal-bldc-sensorless hal-rfid-rc522 hal-bootloader iap-app freertos-two-tasks freertos-queue-uart lesson-blink-2hz lesson-led-on lesson-button-poll lesson-knight-rider lesson-timer-irq lesson-ldr-nightlight lesson-joystick-servos lesson-uart-cmd lesson-sleep-wfi lesson-scope-mystery lesson-debug-average lesson-debug-average-fixed lesson-thermostat lesson-parking lesson-digital-clock cubeide-blinky editor-sdk; do make -C firmware/$d; done
make -C firmware/hal-blinky variants
cargo run --release -p simucleo-cli -- run firmware/bare-blinky/build/bare-blinky.elf --ms 2000
cargo test --release -p simucleo-nucleo --test firmware -- --include-ignored
cargo test --release -p simucleo-nucleo --test lessons -- --include-ignored    # the M32 lesson firmware
cargo test --release -p simucleo-difftest --features unicorn   # needs cmake to build Unicorn
cargo run --release -p simucleo-cli -- run firmware/hal-uart-printf/build/hal-uart-printf.elf --input "hi" --input-at 300
```

The HAL examples are laid out like STM32CubeMX output (`hal-common/` holds
`stm32f4xx_it.c`, `stm32f4xx_hal_msp.c`, `SystemClock_Config()`, the HAL
configuration and the linker script). The FreeRTOS examples share
`freertos-common/` (CubeMX's `FreeRTOSConfig.h`, interrupt handlers with
SVC/PendSV/SysTick owned by FreeRTOS, and the HAL time base on TIM11).
HAL, CMSIS, FreeRTOS and the device files are vendored under `vendor/` (see `vendor/README.md` for sources and licenses).
Building them needs `libnewlib-arm-none-eabi` for `printf`.

## The kit (`app-*` examples)

The application examples set `KIT := 1` in their Makefile, which adds
`hal-common/Src/kit_*.c`: a small library over the HAL (`Inc/kit.h`) for
pins by Arduino name, buttons that keep a press made during a wait, PWM,
tones and servos, the ADC, the I2C and SPI modules, IR, RFID, Bluetooth,
NeoPixels and a two-wheel robot. A `main.c` then holds only what the
application does, and can be edited and built in the browser like any other.
Unused functions are dropped by the linker.

```sh
ls -d firmware/app-* | xargs -P 4 -n 1 make -s -C
cd web && npm run test:apps             # uses every app as a person would
cd web && npm run test:apps -- app-morse
```
