# Simucleo

Nucleo-F401RE 웹 시뮬레이터: Rust 코어를 WASM으로 빌드하고 React + SVG 화면에서 돌린다.
구조와 설계는 README.md와 docs/architecture.md, 부품은 docs/parts.md, 펌웨어는 firmware/README.md에 있다.

## 빌드 순서

뒤 단계가 앞 단계의 결과를 쓴다. `npm` 명령은 `web/`에서 실행한다.

1. `make -C firmware/<이름>` — 예제 ELF (arm-none-eabi-gcc). 사이트에 넣을 때는 `firmware/editor-sdk`도 빌드한다.
2. `npm run examples` — ELF·회로·소스를 `public/examples`로 복사. `--strict`는 빠진 ELF가 있으면 실패한다.
3. `npm run wasm` — `crates/`를 고친 뒤마다. wasm-bindgen-cli는 0.2.130이어야 한다.
4. `npm run dev` 또는 `npm run build`

`build/`, `web/public/examples`, `web/src/wasm/pkg` 등은 생성물이라 커밋하지 않는다.

## 커밋 전 검사

CI(`.github/workflows/ci.yml`)와 같은 명령이다. 고친 곳에 해당하는 것을 돌린다.

- Rust: `cargo fmt --all --check`, `cargo clippy --workspace --all-targets -- -D warnings`, `cargo test --workspace`
- 웹: `npm run typecheck`, `npm test`, `npm run e2e` (`dist/`를 검사하므로 먼저 `npm run build`; 한 파일만: `npm run e2e -- e2e/parts.spec.ts`)
- 펌웨어나 시뮬레이션 속도: `node scripts/bench.mjs --native --seconds 2 --check 1.5`
- 브라우저 컴파일러나 편집 가능한 예제: `npm run test:toolchain`
- 응용 예제나 그 부품: `npm run test:apps` (한 개만: `npm run test:apps -- app-morse`). 새 `app-*`는 시나리오도 추가한다.

## 규칙

- 화면에 보이는 한국어는 `t("…")`로 감싸고 영어를 `web/src/i18n/en/<영역>.ts`에 넣는다. 한국어 원문이 키다.
  빠지면 `npm test`가 실패한다. 자세한 것은 docs/i18n.md.
- 예제의 Makefile은 `../hal-common/hal.mk`를 쓰고, 고유 소스를 `main.c` 하나로 둔다. 그래야 코드 탭에서 고쳐 빌드할 수 있다.
  `app-*`는 `KIT := 1`로 `hal-common/Inc/kit.h`를 쓴다.
- 사용자 문서(`docs/`, README)는 한국어, 코드 주석·`firmware/README.md`·커밋 메시지는 영어로 쓴다.

## 함께 고칠 곳

**새 예제**
- `web/scripts/examples.mjs`의 `EXAMPLES`, 회로 `web/examples/<이름>.simucleo.json`
- 프로젝트 이름의 영어: `web/src/i18n/en/data.ts`
- 예제 창의 제목·설명: `web/scripts/catalog.mjs`, `app-*`는 `catalog-apps.mjs`
- `.github/workflows/ci.yml`의 펌웨어 목록 두 곳(firmware·web 작업). `app-*`와 `pages.yml`은 자동이다.
- 배선 스냅샷: `node scripts/m38-snapshot.mjs` (배선을 일부러 바꿨을 때만. 배치만 바꾼 뒤 돌리면 검사할 기준이 사라진다)
- `firmware/README.md` 표

**새 부품**
- 회로 모델: `crates/circuit/src/sim.rs`의 `rebuild()`, 프로토콜이 있으면 `devices.rs`의 `Device`
- 그림과 핀: `web/src/parts/`에 `PartDef`를 만들고 `parts/index.ts`에 등록. `controls` 없이 `data-action`만 있으면 `pressable`도 적는다(폰 화면)
- 회로도 `web/src/schematic/layout.ts`, 핀 역할 `web/src/cube/wiring.ts`, 실물에서 알아 둘 것 `web/src/phone/real/parts.ts`, 설명 docs/parts.md
- 부품이 새 값을 보여 주면 `PartVisual`(sim.rs) → `sim/protocol.ts` → `App.tsx` → `parts/types.ts`를 함께 잇는다.
