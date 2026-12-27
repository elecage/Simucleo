/*
 * CubeMX-style HAL example: a brushless (BLDC) motor whose hall sensors are
 * read and timed by a timer, which also switches the bridge to the next
 * step (hall sensor interface, RM0368 12.3.18).
 *
 *   A0 (PA0)   hall A, TIM2_CH1 \ open collector: the pins' pull-ups make
 *   D3 (PB3)   hall B, TIM2_CH2  } the high level
 *   D6 (PB10)  hall C, TIM2_CH3 /
 *   D7 (PA8)   TIM1_CH1  -> INHA \
 *   D11 (PA7)  TIM1_CH1N -> INLA  \  high and low switch of each phase:
 *   D8 (PA9)   TIM1_CH2  -> INHB   } CHx and its complement CHxN, 500 ns
 *   A3 (PB0)   TIM1_CH2N -> INLB  /  of dead time between them
 *   D2 (PA10)  TIM1_CH3  -> INHC /   (OUTA -> U, OUTB -> V, OUTC -> W)
 *   PB1        TIM1_CH3N -> INLC     (Morpho CN10)
 *   A1 (PA1)   pot wiper (ADC1): the PWM duty
 *   5V, GND    hall sensor supply;  12 V supply: + to PVDD, - to GND
 *
 * TIM2 sees the XOR of the three halls (TI1S), so every sector change is an
 * edge on TI1. The edge captures the counter (CCR1 = the time of the last
 * sector in us) and resets it; the capture interrupt prepares the step for
 * the new sector in TIM1's preload registers (CCPC). COMMUTATION_DELAY us
 * after the edge OC2REF rises: it is TIM2's TRGO, and TIM1 takes it as its
 * COM event (ITR1, CCUS). So the switches change at an exact time, however
 * late the interrupt came, and the speed needs no counting in software.
 */
#include <stdio.h>
#include "main.h"

#define COMMUTATION_DELAY 20 /* us from the hall edge to the new step */
#define STALL_US 200000      /* no hall edge for so long: standing still */

#define PWM_PERIOD 4200 /* 84 MHz / 4200 = 20 kHz */
#define DEAD_TIME 42    /* DTG: 42 ticks of 1/84 MHz = 500 ns */
#define POLE_PAIRS 4

UART_HandleTypeDef huart2;
ADC_HandleTypeDef hadc1;
TIM_HandleTypeDef htim1, htim2;

static void MX_GPIO_Init(void);
static void MX_USART2_UART_Init(void);
static void MX_ADC1_Init(void);
static void MX_TIM1_Init(void);
static void MX_TIM2_Init(void);

/* For each hall code (C B A): the phase that chops (high side PWM) and
 * the phase whose low side is on; 0 and 7 cannot happen (all off). */
static const int8_t HIGH[8] = {-1, 1, 2, 1, 0, 0, 2, -1};
static const int8_t LOW[8] = {-1, 2, 0, 0, 1, 2, 1, -1};

static volatile uint32_t sector_us; /* the last sector, 0: not known */

static unsigned hall_code(void)
{
  return (HAL_GPIO_ReadPin(GPIOA, GPIO_PIN_0) == GPIO_PIN_SET) |
         (HAL_GPIO_ReadPin(GPIOB, GPIO_PIN_3) == GPIO_PIN_SET) << 1 |
         (HAL_GPIO_ReadPin(GPIOB, GPIO_PIN_10) == GPIO_PIN_SET) << 2;
}

/* OCxM field and CCxE | CCxNE of phase p (channel p + 1). */
static void set_phase(uint32_t *ccmr1, uint32_t *ccmr2, uint32_t *ccer, int p, uint32_t mode, int on)
{
  if (p < 2)
  {
    *ccmr1 = (*ccmr1 & ~(TIM_CCMR1_OC1M << (8 * p))) | mode << (8 * p);
  }
  else
  {
    *ccmr2 = (*ccmr2 & ~TIM_CCMR2_OC3M) | mode;
  }
  uint32_t both = (TIM_CCER_CC1E | TIM_CCER_CC1NE) << (4 * p);
  *ccer = on ? *ccer | both : *ccer & ~both;
}

/* Write the step for the halls now. Preloaded (CCPC), it waits for COM. */
static void prepare_step(void)
{
  unsigned code = hall_code();
  uint32_t ccmr1 = TIM1->CCMR1, ccmr2 = TIM1->CCMR2, ccer = TIM1->CCER;
  for (int p = 0; p < 3; p++)
  {
    if (p == HIGH[code])
    {
      set_phase(&ccmr1, &ccmr2, &ccer, p, TIM_OCMODE_PWM1, 1);
    }
    else if (p == LOW[code])
    {
      /* OCxREF low: CHx off, CHxN (low side) on. */
      set_phase(&ccmr1, &ccmr2, &ccer, p, TIM_OCMODE_FORCED_INACTIVE, 1);
    }
    else
    {
      set_phase(&ccmr1, &ccmr2, &ccer, p, TIM_OCMODE_PWM1, 0);
    }
  }
  TIM1->CCMR1 = ccmr1;
  TIM1->CCMR2 = ccmr2;
  TIM1->CCER = ccer;
}

/* The halls changed: TIM2 has captured the sector's time and restarted. */
void HAL_TIM_IC_CaptureCallback(TIM_HandleTypeDef *htim)
{
  prepare_step();
  sector_us = HAL_TIM_ReadCapturedValue(htim, TIM_CHANNEL_1);
}

void TIM2_IRQHandler(void)
{
  HAL_TIM_IRQHandler(&htim2);
}

static uint32_t read_pot(void)
{
  HAL_ADC_Start(&hadc1);
  if (HAL_ADC_PollForConversion(&hadc1, 10) != HAL_OK)
  {
    Error_Handler();
  }
  uint32_t v = HAL_ADC_GetValue(&hadc1);
  HAL_ADC_Stop(&hadc1);
  return v;
}

int main(void)
{
  HAL_Init();
  SystemClock_Config();
  MX_GPIO_Init();
  MX_USART2_UART_Init();
  MX_ADC1_Init();
  MX_TIM1_Init();
  MX_TIM2_Init();
  printf("BLDC hall timer: halls A0 D3 D6 on TIM2 (XOR), COM of TIM1 %d us after each edge; pot A1\r\n",
         COMMUTATION_DELAY);
  /* All six outputs on (the step decides which drive), MOE set. */
  for (uint32_t ch = TIM_CHANNEL_1; ch <= TIM_CHANNEL_3; ch += 4)
  {
    HAL_TIM_PWM_Start(&htim1, ch);
    HAL_TIMEx_PWMN_Start(&htim1, ch);
  }
  if (HAL_TIMEx_HallSensor_Start_IT(&htim2) != HAL_OK)
  {
    Error_Handler();
  }
  /* The first step: there is no hall edge yet to start it. */
  prepare_step();
  TIM1->EGR = TIM_EGR_COMG;

  uint32_t last = HAL_GetTick();
  while (1)
  {
    /* Duty from the pot; preloaded, it takes effect at the next update. */
    uint32_t pot = read_pot();
    uint32_t ccr = pot * PWM_PERIOD / 4095;
    __HAL_TIM_SET_COMPARE(&htim1, TIM_CHANNEL_1, ccr);
    __HAL_TIM_SET_COMPARE(&htim1, TIM_CHANNEL_2, ccr);
    __HAL_TIM_SET_COMPARE(&htim1, TIM_CHANNEL_3, ccr);
    uint32_t t = HAL_GetTick();
    if (t - last >= 500)
    {
      last = t;
      uint32_t us = __HAL_TIM_GET_COUNTER(&htim2) < STALL_US ? sector_us : 0;
      /* Six sectors per electrical turn, POLE_PAIRS of those per turn. */
      uint32_t rpm = us ? 60000000 / (us * 6 * POLE_PAIRS) : 0;
      printf("duty %3lu %%  sector %5lu us  rpm %lu\r\n", (unsigned long)(pot * 100 / 4095), (unsigned long)us,
             (unsigned long)rpm);
    }
    HAL_Delay(20);
  }
}

/* ------------------------------------------------------- peripherals */

static void MX_GPIO_Init(void)
{
  __HAL_RCC_GPIOA_CLK_ENABLE();
  __HAL_RCC_GPIOB_CLK_ENABLE();
}

/* TIM2 counts microseconds since the last hall edge. */
static void MX_TIM2_Init(void)
{
  TIM_HallSensor_InitTypeDef hall = {0};
  htim2.Instance = TIM2;
  htim2.Init.Prescaler = 84 - 1; /* 1 MHz */
  htim2.Init.CounterMode = TIM_COUNTERMODE_UP;
  htim2.Init.Period = 0xFFFFFFFF;
  htim2.Init.ClockDivision = TIM_CLOCKDIVISION_DIV1;
  htim2.Init.AutoReloadPreload = TIM_AUTORELOAD_PRELOAD_DISABLE;
  hall.IC1Polarity = TIM_ICPOLARITY_RISING;
  hall.IC1Prescaler = TIM_ICPSC_DIV1;
  hall.IC1Filter = 15; /* 8 samples at 84 MHz / 32: shorter than 3 us is noise */
  hall.Commutation_Delay = COMMUTATION_DELAY;
  /* Sets TI1S, capture on TRC, reset mode, OC2 in PWM mode 2 and TRGO =
   * OC2REF. */
  if (HAL_TIMEx_HallSensor_Init(&htim2, &hall) != HAL_OK)
  {
    Error_Handler();
  }
  HAL_NVIC_SetPriority(TIM2_IRQn, 0, 0);
  HAL_NVIC_EnableIRQ(TIM2_IRQn);
}

void HAL_TIMEx_HallSensor_MspInit(TIM_HandleTypeDef *htim)
{
  if (htim->Instance == TIM2)
  {
    GPIO_InitTypeDef g = {0};
    __HAL_RCC_TIM2_CLK_ENABLE();
    /* Halls: open collector, so pull-ups. */
    g.Mode = GPIO_MODE_AF_PP;
    g.Pull = GPIO_PULLUP;
    g.Speed = GPIO_SPEED_FREQ_LOW;
    g.Alternate = GPIO_AF1_TIM2;
    g.Pin = GPIO_PIN_0;
    HAL_GPIO_Init(GPIOA, &g);
    g.Pin = GPIO_PIN_3 | GPIO_PIN_10;
    HAL_GPIO_Init(GPIOB, &g);
  }
}

static void MX_TIM1_Init(void)
{
  TIM_OC_InitTypeDef oc = {0};
  TIM_BreakDeadTimeConfigTypeDef bdt = {0};
  htim1.Instance = TIM1;
  htim1.Init.Prescaler = 0;
  htim1.Init.CounterMode = TIM_COUNTERMODE_UP;
  htim1.Init.Period = PWM_PERIOD - 1;
  htim1.Init.ClockDivision = TIM_CLOCKDIVISION_DIV1; /* tDTS = 1/84 MHz */
  htim1.Init.RepetitionCounter = 0;
  htim1.Init.AutoReloadPreload = TIM_AUTORELOAD_PRELOAD_ENABLE;
  if (HAL_TIM_PWM_Init(&htim1) != HAL_OK)
  {
    Error_Handler();
  }
  oc.OCMode = TIM_OCMODE_PWM1;
  oc.Pulse = PWM_PERIOD / 2;
  oc.OCPolarity = TIM_OCPOLARITY_HIGH;
  oc.OCNPolarity = TIM_OCNPOLARITY_HIGH;
  oc.OCFastMode = TIM_OCFAST_DISABLE;
  oc.OCIdleState = TIM_OCIDLESTATE_RESET;   /* OISx = 0: off at a break */
  oc.OCNIdleState = TIM_OCNIDLESTATE_RESET; /* OISxN = 0 */
  for (uint32_t ch = TIM_CHANNEL_1; ch <= TIM_CHANNEL_3; ch += 4)
  {
    if (HAL_TIM_PWM_ConfigChannel(&htim1, &oc, ch) != HAL_OK)
    {
      Error_Handler();
    }
  }
  /* Off-state outputs driven inactive (OSSR, OSSI), dead time, no BKIN
   * pin. */
  bdt.OffStateRunMode = TIM_OSSR_ENABLE;
  bdt.OffStateIDLEMode = TIM_OSSI_ENABLE;
  bdt.LockLevel = TIM_LOCKLEVEL_OFF;
  bdt.DeadTime = DEAD_TIME;
  bdt.BreakState = TIM_BREAK_DISABLE;
  bdt.BreakPolarity = TIM_BREAKPOLARITY_HIGH;
  bdt.AutomaticOutput = TIM_AUTOMATICOUTPUT_DISABLE;
  if (HAL_TIMEx_ConfigBreakDeadTime(&htim1, &bdt) != HAL_OK)
  {
    Error_Handler();
  }
  /* CCPC: modes and enables preloaded, taken over by a COM event; CCUS:
   * TIM2's TRGO (ITR1) makes one, as well as EGR.COMG. */
  if (HAL_TIMEx_ConfigCommutEvent(&htim1, TIM_TS_ITR1, TIM_COMMUTATION_TRGI) != HAL_OK)
  {
    Error_Handler();
  }
}

void HAL_TIM_PWM_MspInit(TIM_HandleTypeDef *htim)
{
  if (htim->Instance == TIM1)
  {
    GPIO_InitTypeDef g = {0};
    __HAL_RCC_TIM1_CLK_ENABLE();
    __HAL_RCC_GPIOA_CLK_ENABLE();
    __HAL_RCC_GPIOB_CLK_ENABLE();
    g.Mode = GPIO_MODE_AF_PP;
    g.Pull = GPIO_NOPULL;
    g.Speed = GPIO_SPEED_FREQ_HIGH;
    g.Alternate = GPIO_AF1_TIM1;
    /* PA8, PA9, PA10 = CH1-CH3; PA7 = CH1N */
    g.Pin = GPIO_PIN_7 | GPIO_PIN_8 | GPIO_PIN_9 | GPIO_PIN_10;
    HAL_GPIO_Init(GPIOA, &g);
    /* PB0 = CH2N, PB1 = CH3N */
    g.Pin = GPIO_PIN_0 | GPIO_PIN_1;
    HAL_GPIO_Init(GPIOB, &g);
  }
}

static void MX_ADC1_Init(void)
{
  ADC_ChannelConfTypeDef ch = {0};
  hadc1.Instance = ADC1;
  hadc1.Init.ClockPrescaler = ADC_CLOCK_SYNC_PCLK_DIV4;
  hadc1.Init.Resolution = ADC_RESOLUTION_12B;
  hadc1.Init.ScanConvMode = DISABLE;
  hadc1.Init.ContinuousConvMode = DISABLE;
  hadc1.Init.DiscontinuousConvMode = DISABLE;
  hadc1.Init.ExternalTrigConvEdge = ADC_EXTERNALTRIGCONVEDGE_NONE;
  hadc1.Init.ExternalTrigConv = ADC_SOFTWARE_START;
  hadc1.Init.DataAlign = ADC_DATAALIGN_RIGHT;
  hadc1.Init.NbrOfConversion = 1;
  hadc1.Init.DMAContinuousRequests = DISABLE;
  hadc1.Init.EOCSelection = ADC_EOC_SINGLE_CONV;
  if (HAL_ADC_Init(&hadc1) != HAL_OK)
  {
    Error_Handler();
  }
  ch.Channel = ADC_CHANNEL_1;
  ch.Rank = 1;
  ch.SamplingTime = ADC_SAMPLETIME_84CYCLES;
  if (HAL_ADC_ConfigChannel(&hadc1, &ch) != HAL_OK)
  {
    Error_Handler();
  }
}

void HAL_ADC_MspInit(ADC_HandleTypeDef *hadc)
{
  if (hadc->Instance == ADC1)
  {
    GPIO_InitTypeDef g = {0};
    __HAL_RCC_ADC1_CLK_ENABLE();
    __HAL_RCC_GPIOA_CLK_ENABLE();
    g.Pin = GPIO_PIN_1; /* PA1 = A1 */
    g.Mode = GPIO_MODE_ANALOG;
    g.Pull = GPIO_NOPULL;
    HAL_GPIO_Init(GPIOA, &g);
  }
}

static void MX_USART2_UART_Init(void)
{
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
}
