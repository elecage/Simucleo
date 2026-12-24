/* kit: clock, console, pins, time, buttons, ADC and PWM. See kit.h. */
#include "kit.h"

/* newlib-nano leaves %f out of printf and scanf unless something asks for it. */
__asm__(".global _printf_float\n.global _scanf_float\n");

UART_HandleTypeDef huart2;

typedef struct
{
  GPIO_TypeDef *port;
  uint16_t pin;
  int8_t adc; /* ADC1 channel or -1 */
  TIM_TypeDef *tim;
  uint8_t channel; /* 1–4 */
  uint8_t af;
} PinInfo;

static const PinInfo PINS[] = {
    [D0] = {GPIOA, GPIO_PIN_3, -1, 0, 0, 0},
    [D1] = {GPIOA, GPIO_PIN_2, -1, 0, 0, 0},
    [D2] = {GPIOA, GPIO_PIN_10, -1, TIM1, 3, GPIO_AF1_TIM1},
    [D3] = {GPIOB, GPIO_PIN_3, -1, TIM2, 2, GPIO_AF1_TIM2},
    [D4] = {GPIOB, GPIO_PIN_5, -1, TIM3, 2, GPIO_AF2_TIM3},
    [D5] = {GPIOB, GPIO_PIN_4, -1, TIM3, 1, GPIO_AF2_TIM3},
    [D6] = {GPIOB, GPIO_PIN_10, -1, TIM2, 3, GPIO_AF1_TIM2},
    [D7] = {GPIOA, GPIO_PIN_8, -1, TIM1, 1, GPIO_AF1_TIM1},
    [D8] = {GPIOA, GPIO_PIN_9, -1, TIM1, 2, GPIO_AF1_TIM1},
    [D9] = {GPIOC, GPIO_PIN_7, -1, TIM3, 2, GPIO_AF2_TIM3},
    [D10] = {GPIOB, GPIO_PIN_6, -1, TIM4, 1, GPIO_AF2_TIM4},
    [D11] = {GPIOA, GPIO_PIN_7, -1, TIM3, 2, GPIO_AF2_TIM3},
    [D12] = {GPIOA, GPIO_PIN_6, -1, TIM3, 1, GPIO_AF2_TIM3},
    [D13] = {GPIOA, GPIO_PIN_5, -1, TIM2, 1, GPIO_AF1_TIM2},
    [D14] = {GPIOB, GPIO_PIN_9, -1, TIM4, 4, GPIO_AF2_TIM4},
    [D15] = {GPIOB, GPIO_PIN_8, -1, TIM4, 3, GPIO_AF2_TIM4},
    [A0] = {GPIOA, GPIO_PIN_0, 0, TIM2, 1, GPIO_AF1_TIM2},
    [A1] = {GPIOA, GPIO_PIN_1, 1, TIM2, 2, GPIO_AF1_TIM2},
    [A2] = {GPIOA, GPIO_PIN_4, 4, 0, 0, 0},
    [A3] = {GPIOB, GPIO_PIN_0, 8, TIM3, 3, GPIO_AF2_TIM3},
    [A4] = {GPIOC, GPIO_PIN_1, 11, 0, 0, 0},
    [A5] = {GPIOC, GPIO_PIN_0, 10, 0, 0, 0},
    [BUTTON] = {GPIOC, GPIO_PIN_13, -1, 0, 0, 0},
};

/* ------------------------------------------------------------- pins */

static void configure(Pin p, uint32_t mode, uint32_t pull, uint32_t af)
{
  GPIO_InitTypeDef g = {0};
  g.Pin = PINS[p].pin;
  g.Mode = mode;
  g.Pull = pull;
  g.Speed = GPIO_SPEED_FREQ_HIGH;
  g.Alternate = af;
  HAL_GPIO_Init(PINS[p].port, &g);
}

void pin_out(Pin p)
{
  HAL_GPIO_WritePin(PINS[p].port, PINS[p].pin, GPIO_PIN_RESET);
  configure(p, GPIO_MODE_OUTPUT_PP, GPIO_NOPULL, 0);
}

void pin_open_drain(Pin p)
{
  HAL_GPIO_WritePin(PINS[p].port, PINS[p].pin, GPIO_PIN_SET);
  configure(p, GPIO_MODE_OUTPUT_OD, GPIO_PULLUP, 0);
}

void pin_in(Pin p) { configure(p, GPIO_MODE_INPUT, GPIO_NOPULL, 0); }
void pin_in_pullup(Pin p) { configure(p, GPIO_MODE_INPUT, GPIO_PULLUP, 0); }

void pin_write(Pin p, int level)
{
  HAL_GPIO_WritePin(PINS[p].port, PINS[p].pin, level ? GPIO_PIN_SET : GPIO_PIN_RESET);
}

void pin_toggle(Pin p) { HAL_GPIO_TogglePin(PINS[p].port, PINS[p].pin); }
int pin_read(Pin p) { return HAL_GPIO_ReadPin(PINS[p].port, PINS[p].pin) == GPIO_PIN_SET; }

/* The port and pin mask, for the other kit files. */
GPIO_TypeDef *kit_port(Pin p) { return PINS[p].port; }
uint16_t kit_mask(Pin p) { return PINS[p].pin; }

/* ---------------------------------------------------------- console */

/* Received characters, filled by the interrupt. */
static volatile char rx[128];
static volatile uint8_t rx_head, rx_tail;
static uint8_t rx_byte;

void kit_console_received(void)
{
  uint8_t next = (rx_head + 1) % sizeof rx;
  if (next != rx_tail)
  {
    rx[rx_head] = (char)rx_byte;
    rx_head = next;
  }
  HAL_UART_Receive_IT(&huart2, &rx_byte, 1);
}

/* kit_bt.c has the other half when Bluetooth is used. */
__attribute__((weak)) void kit_bt_received(void) {}

void HAL_UART_RxCpltCallback(UART_HandleTypeDef *huart)
{
  if (huart->Instance == USART2)
  {
    kit_console_received();
  }
  else
  {
    kit_bt_received();
  }
}

bool console_line(char *buf, int size)
{
  static char line[80];
  static unsigned n;
  while (rx_tail != rx_head)
  {
    char c = rx[rx_tail];
    rx_tail = (rx_tail + 1) % sizeof rx;
    if (c == '\r' || c == '\n')
    {
      if (n == 0)
      {
        continue; /* the LF after a CR */
      }
      line[n] = 0;
      n = 0;
      snprintf(buf, (size_t)size, "%s", line);
      return true;
    }
    if (n < sizeof line - 1)
    {
      line[n++] = c;
    }
  }
  return false;
}

void kit_init(void)
{
  HAL_Init();
  SystemClock_Config();
  __HAL_RCC_GPIOA_CLK_ENABLE();
  __HAL_RCC_GPIOB_CLK_ENABLE();
  __HAL_RCC_GPIOC_CLK_ENABLE();
  /* TIM5 counts microseconds (84 MHz / 84), 32 bits. */
  __HAL_RCC_TIM5_CLK_ENABLE();
  TIM5->PSC = SystemCoreClock / 1000000 - 1;
  TIM5->EGR = TIM_EGR_UG;
  TIM5->CR1 = TIM_CR1_CEN;
  pin_out(LED);
  pin_in(BUTTON);
  huart2.Instance = USART2;
  huart2.Init.BaudRate = 115200;
  huart2.Init.WordLength = UART_WORDLENGTH_8B;
  huart2.Init.StopBits = UART_STOPBITS_1;
  huart2.Init.Parity = UART_PARITY_NONE;
  huart2.Init.Mode = UART_MODE_TX_RX;
  huart2.Init.HwFlowCtl = UART_HWCONTROL_NONE;
  huart2.Init.OverSampling = UART_OVERSAMPLING_16;
  if (HAL_UART_Init(&huart2) != HAL_OK)
  {
    Error_Handler();
  }
  HAL_UART_Receive_IT(&huart2, &rx_byte, 1);
}

/* ------------------------------------------------------------- time */

uint32_t millis(void) { return HAL_GetTick(); }
uint32_t micros(void) { return TIM5->CNT; }

void wait_ms(uint32_t ms)
{
  uint32_t start = HAL_GetTick();
  while (HAL_GetTick() - start <= ms) /* at least `ms`: the first tick may be near */
  {
    __WFI(); /* SysTick wakes it every millisecond */
  }
}

void wait_us(uint32_t us)
{
  uint32_t start = micros();
  while (micros() - start <= us) /* at least `us`: an HC-SR04 ignores a 9.9 µs trigger */
  {
  }
}

bool every(uint32_t *last, uint32_t ms)
{
  uint32_t now = HAL_GetTick();
  if (now - *last < ms)
  {
    return false;
  }
  /* Keep the beat, unless it fell far behind. */
  *last = now - *last < 2 * ms ? *last + ms : now;
  return true;
}

/* ---------------------------------------------------------- buttons */

static Button *watched[8];

/* SysTick, every millisecond (in place of the HAL's weak one). */
void HAL_IncTick(void)
{
  uwTick += (uint32_t)uwTickFreq;
  for (int i = 0; i < 8 && watched[i] != NULL; i++)
  {
    Button *b = watched[i];
    bool now = !pin_read(b->pin);
    b->changing = now == b->down ? 0 : b->changing + 1;
    if (b->changing >= 20) /* steady for 20 ms */
    {
      b->down = now;
      b->pressed = b->pressed || now;
      b->changing = 0;
    }
  }
}

bool button_down(Button *b)
{
  if (!b->ready)
  {
    b->ready = true;
    if (b->pin != BUTTON)
    {
      pin_in_pullup(b->pin);
    }
    for (int i = 0; i < 8; i++)
    {
      if (watched[i] == NULL)
      {
        watched[i] = b;
        break;
      }
    }
  }
  return b->down;
}

bool button_pressed(Button *b)
{
  button_down(b);
  bool pressed = b->pressed;
  b->pressed = false;
  return pressed;
}

bool button_held(Button *b, uint32_t ms)
{
  static struct { Button *b; uint32_t from; bool done; } held[4];
  for (int i = 0; i < 4; i++)
  {
    if (held[i].b == b || held[i].b == NULL)
    {
      held[i].b = b;
      if (!button_down(b))
      {
        held[i].from = millis();
        held[i].done = false;
      }
      else if (!held[i].done && millis() - held[i].from >= ms)
      {
        held[i].done = true;
        return true;
      }
      return false;
    }
  }
  return false;
}

/* -------------------------------------------------------------- ADC */

int adc_read(Pin p)
{
  static ADC_HandleTypeDef hadc;
  static uint32_t ready; /* pins set to analog */
  if (hadc.Instance == NULL)
  {
    __HAL_RCC_ADC1_CLK_ENABLE();
    hadc.Instance = ADC1;
    hadc.Init.ClockPrescaler = ADC_CLOCK_SYNC_PCLK_DIV4;
    hadc.Init.Resolution = ADC_RESOLUTION_12B;
    hadc.Init.ExternalTrigConvEdge = ADC_EXTERNALTRIGCONVEDGE_NONE;
    hadc.Init.ExternalTrigConv = ADC_SOFTWARE_START;
    hadc.Init.DataAlign = ADC_DATAALIGN_RIGHT;
    hadc.Init.NbrOfConversion = 1;
    hadc.Init.EOCSelection = ADC_EOC_SINGLE_CONV;
    HAL_ADC_Init(&hadc);
  }
  if (PINS[p].adc < 0)
  {
    return 0; /* only A0–A5 */
  }
  if (!(ready & 1u << p))
  {
    configure(p, GPIO_MODE_ANALOG, GPIO_NOPULL, 0);
    ready |= 1u << p;
  }
  ADC_ChannelConfTypeDef c = {0};
  c.Channel = (uint32_t)PINS[p].adc;
  c.Rank = 1;
  c.SamplingTime = ADC_SAMPLETIME_84CYCLES;
  HAL_ADC_ConfigChannel(&hadc, &c);
  HAL_ADC_Start(&hadc);
  HAL_ADC_PollForConversion(&hadc, 2);
  int v = (int)HAL_ADC_GetValue(&hadc);
  HAL_ADC_Stop(&hadc);
  return v;
}

float adc_volts(Pin p) { return adc_read(p) * 3.3f / 4095.0f; }

int map_range(int x, int in0, int in1, int out0, int out1)
{
  int64_t v = out0 + (int64_t)(x - in0) * (out1 - out0) / (in1 - in0);
  int lo = out0 < out1 ? out0 : out1, hi = out0 < out1 ? out1 : out0;
  return v < lo ? lo : v > hi ? hi : (int)v;
}

float clampf(float x, float lo, float hi) { return x < lo ? lo : x > hi ? hi : x; }

/* -------------------------------------------------------------- PWM */

void pwm_init(Pin p, uint32_t hz)
{
  const PinInfo *i = &PINS[p];
  if (i->tim == NULL || hz == 0)
  {
    return;
  }
  if (i->tim == TIM1) __HAL_RCC_TIM1_CLK_ENABLE();
  if (i->tim == TIM2) __HAL_RCC_TIM2_CLK_ENABLE();
  if (i->tim == TIM3) __HAL_RCC_TIM3_CLK_ENABLE();
  if (i->tim == TIM4) __HAL_RCC_TIM4_CLK_ENABLE();
  /* 84 MHz / (PSC + 1) / (ARR + 1) = hz, with ARR as large as 16 bits allow. */
  uint32_t ticks = SystemCoreClock / hz;
  uint32_t psc = ticks / 65536;
  TIM_HandleTypeDef h = {0};
  h.Instance = i->tim;
  h.Init.Prescaler = psc;
  h.Init.CounterMode = TIM_COUNTERMODE_UP;
  h.Init.Period = ticks / (psc + 1) - 1;
  h.Init.AutoReloadPreload = TIM_AUTORELOAD_PRELOAD_ENABLE;
  HAL_TIM_PWM_Init(&h);
  TIM_OC_InitTypeDef oc = {0};
  oc.OCMode = TIM_OCMODE_PWM1;
  oc.OCPolarity = TIM_OCPOLARITY_HIGH;
  uint32_t ch = (uint32_t)(i->channel - 1) * 4; /* TIM_CHANNEL_1… */
  HAL_TIM_PWM_ConfigChannel(&h, &oc, ch);
  configure(p, GPIO_MODE_AF_PP, GPIO_NOPULL, i->af);
  HAL_TIM_PWM_Start(&h, ch);
}

/* The capture/compare register of the pin's channel. */
static volatile uint32_t *ccr(Pin p) { return &PINS[p].tim->CCR1 + (PINS[p].channel - 1); }

void pwm_write(Pin p, float duty)
{
  if (PINS[p].tim != NULL)
  {
    *ccr(p) = (uint32_t)(clampf(duty, 0, 1) * (float)(PINS[p].tim->ARR + 1) + 0.5f);
  }
}

void servo_init(Pin p) { pwm_init(p, 50); }

void servo_write(Pin p, float degrees)
{
  /* 0.5 ms = 0°, 2.5 ms = 180° in a 20 ms period. */
  pwm_write(p, (0.5f + clampf(degrees, 0, 180) / 90.0f) / 20.0f);
}

void tone(Pin p, uint32_t hz)
{
  static uint32_t now[NO_PIN];
  if (now[p] == hz) /* silent from the start: the timer may have no clock yet */
  {
    return;
  }
  if (hz != 0)
  {
    pwm_init(p, hz);
  }
  now[p] = hz;
  pwm_write(p, hz != 0 ? 0.5f : 0);
}

void beep(Pin p, uint32_t hz, uint32_t ms)
{
  tone(p, hz);
  wait_ms(ms);
  tone(p, 0);
}
