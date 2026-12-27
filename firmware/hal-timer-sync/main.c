/*
 * CubeMX-style HAL example: timers that clock, gate and start each other.
 *
 *   D12 (PA6, TIM3_CH1)  a test signal, 50 % PWM; B1 changes its frequency
 *   A0  (PA0, TIM2_ETR)  a wire from D12: the signal to measure
 *   D8  (PA9, TIM1_CH2)  a button to GND (internal pull-up)
 *   D7  (PA8, TIM1_CH1)  an LED through a resistor to GND
 *
 * Frequency counter: TIM2 is clocked by the signal itself (external clock
 * mode 2, the ETR pin) and counts only while TIM4 runs (gated mode on ITR3,
 * TIM4's TRGO). TIM4 runs once for exactly 100 ms (one pulse), so the count
 * times 10 is the frequency.
 *
 * One-shot light: pressing the button starts TIM1 (trigger mode, TI2FP2,
 * falling edge). TIM1 lights the LED for 500 ms (PWM mode 2, one pulse) and
 * stops. No interrupt and no code runs for it.
 */
#include <stdio.h>
#include "main.h"

UART_HandleTypeDef huart2;
TIM_HandleTypeDef htim1, htim2, htim3, htim4;

static void MX_GPIO_Init(void);
static void MX_TIM1_Init(void);
static void MX_TIM2_Init(void);
static void MX_TIM3_Init(void);
static void MX_TIM4_Init(void);
static void MX_USART2_UART_Init(void);

static void check(HAL_StatusTypeDef status)
{
  if (status != HAL_OK)
  {
    Error_Handler();
  }
}

/* The test signal: TIM3 counts at 1 MHz. */
static void set_signal(uint32_t hz)
{
  __HAL_TIM_SET_AUTORELOAD(&htim3, 1000000 / hz - 1);
  __HAL_TIM_SET_COMPARE(&htim3, TIM_CHANNEL_1, 1000000 / hz / 2);
}

/* Pulses on ETR while TIM4 holds the gate open for 100 ms, times 10. */
static uint32_t measure_hz(void)
{
  __HAL_TIM_SET_COUNTER(&htim2, 0);
  HAL_TIM_Base_Start(&htim4);
  while (htim4.Instance->CR1 & TIM_CR1_CEN)
  {
  }
  HAL_TIM_Base_Stop(&htim4);
  return __HAL_TIM_GET_COUNTER(&htim2) * 10;
}

int main(void)
{
  static const uint32_t hz[] = {1000, 2500, 10000};
  int n = 0;
  int was_pressed = 0;

  HAL_Init();
  SystemClock_Config();
  MX_GPIO_Init();
  MX_USART2_UART_Init();
  MX_TIM1_Init();
  MX_TIM2_Init();
  MX_TIM3_Init();
  MX_TIM4_Init();

  set_signal(hz[n]);
  HAL_TIM_PWM_Start(&htim3, TIM_CHANNEL_1);
  HAL_TIM_Base_Start(&htim2);
  /* In trigger mode this turns the output on; the button starts the counter. */
  HAL_TIM_PWM_Start(&htim1, TIM_CHANNEL_1);
  printf("Timer sync: D12 -> A0 frequency counter, button on D8 lights D7\r\n");

  while (1)
  {
    printf("signal %5lu Hz, measured %5lu Hz\r\n", (unsigned long)hz[n], (unsigned long)measure_hz());
    for (int i = 0; i < 40; i++)
    {
      int pressed = HAL_GPIO_ReadPin(B1_GPIO_Port, B1_Pin) == GPIO_PIN_RESET;
      if (pressed && !was_pressed)
      {
        n = (n + 1) % 3;
        set_signal(hz[n]);
      }
      was_pressed = pressed;
      HAL_Delay(10);
    }
  }
}

/* The button's falling edge starts one 500 ms pulse on CH1. */
static void MX_TIM1_Init(void)
{
  TIM_OC_InitTypeDef sConfigOC = {0};
  TIM_SlaveConfigTypeDef sSlaveConfig = {0};

  htim1.Instance = TIM1;
  htim1.Init.Prescaler = 8400 - 1; /* 10 kHz */
  htim1.Init.CounterMode = TIM_COUNTERMODE_UP;
  htim1.Init.Period = 5000;
  htim1.Init.ClockDivision = TIM_CLOCKDIVISION_DIV1;
  htim1.Init.RepetitionCounter = 0;
  htim1.Init.AutoReloadPreload = TIM_AUTORELOAD_PRELOAD_DISABLE;
  check(HAL_TIM_PWM_Init(&htim1));
  check(HAL_TIM_OnePulse_Init(&htim1, TIM_OPMODE_SINGLE));
  sSlaveConfig.SlaveMode = TIM_SLAVEMODE_TRIGGER;
  sSlaveConfig.InputTrigger = TIM_TS_TI2FP2;
  sSlaveConfig.TriggerPolarity = TIM_TRIGGERPOLARITY_FALLING;
  sSlaveConfig.TriggerFilter = 0;
  check(HAL_TIM_SlaveConfigSynchro(&htim1, &sSlaveConfig));
  sConfigOC.OCMode = TIM_OCMODE_PWM2; /* low at CNT = 0, high until ARR */
  sConfigOC.Pulse = 1;
  sConfigOC.OCPolarity = TIM_OCPOLARITY_HIGH;
  sConfigOC.OCNPolarity = TIM_OCNPOLARITY_HIGH;
  sConfigOC.OCFastMode = TIM_OCFAST_DISABLE;
  sConfigOC.OCIdleState = TIM_OCIDLESTATE_RESET;
  sConfigOC.OCNIdleState = TIM_OCNIDLESTATE_RESET;
  check(HAL_TIM_PWM_ConfigChannel(&htim1, &sConfigOC, TIM_CHANNEL_1));
}

/* Clocked by ETR, gated by TIM4. */
static void MX_TIM2_Init(void)
{
  TIM_ClockConfigTypeDef sClockSourceConfig = {0};
  TIM_SlaveConfigTypeDef sSlaveConfig = {0};

  htim2.Instance = TIM2;
  htim2.Init.Prescaler = 0;
  htim2.Init.CounterMode = TIM_COUNTERMODE_UP;
  htim2.Init.Period = 0xFFFFFFFF;
  htim2.Init.ClockDivision = TIM_CLOCKDIVISION_DIV1;
  htim2.Init.AutoReloadPreload = TIM_AUTORELOAD_PRELOAD_DISABLE;
  check(HAL_TIM_Base_Init(&htim2));
  sClockSourceConfig.ClockSource = TIM_CLOCKSOURCE_ETRMODE2;
  sClockSourceConfig.ClockPolarity = TIM_CLOCKPOLARITY_NONINVERTED;
  sClockSourceConfig.ClockPrescaler = TIM_CLOCKPRESCALER_DIV1;
  sClockSourceConfig.ClockFilter = 0;
  check(HAL_TIM_ConfigClockSource(&htim2, &sClockSourceConfig));
  sSlaveConfig.SlaveMode = TIM_SLAVEMODE_GATED;
  sSlaveConfig.InputTrigger = TIM_TS_ITR3; /* TIM4 */
  check(HAL_TIM_SlaveConfigSynchro(&htim2, &sSlaveConfig));
}

static void MX_TIM3_Init(void)
{
  TIM_OC_InitTypeDef sConfigOC = {0};

  htim3.Instance = TIM3;
  htim3.Init.Prescaler = 84 - 1; /* 1 MHz */
  htim3.Init.CounterMode = TIM_COUNTERMODE_UP;
  htim3.Init.Period = 1000 - 1;
  htim3.Init.ClockDivision = TIM_CLOCKDIVISION_DIV1;
  htim3.Init.AutoReloadPreload = TIM_AUTORELOAD_PRELOAD_ENABLE;
  check(HAL_TIM_PWM_Init(&htim3));
  sConfigOC.OCMode = TIM_OCMODE_PWM1;
  sConfigOC.Pulse = 500;
  sConfigOC.OCPolarity = TIM_OCPOLARITY_HIGH;
  sConfigOC.OCFastMode = TIM_OCFAST_DISABLE;
  check(HAL_TIM_PWM_ConfigChannel(&htim3, &sConfigOC, TIM_CHANNEL_1));
}

/* Runs once for 100 ms; TRGO is its counter enable. */
static void MX_TIM4_Init(void)
{
  TIM_MasterConfigTypeDef sMasterConfig = {0};

  htim4.Instance = TIM4;
  htim4.Init.Prescaler = 8400 - 1; /* 10 kHz */
  htim4.Init.CounterMode = TIM_COUNTERMODE_UP;
  htim4.Init.Period = 1000 - 1;
  htim4.Init.ClockDivision = TIM_CLOCKDIVISION_DIV1;
  htim4.Init.AutoReloadPreload = TIM_AUTORELOAD_PRELOAD_DISABLE;
  check(HAL_TIM_Base_Init(&htim4));
  check(HAL_TIM_OnePulse_Init(&htim4, TIM_OPMODE_SINGLE));
  sMasterConfig.MasterOutputTrigger = TIM_TRGO_ENABLE;
  sMasterConfig.MasterSlaveMode = TIM_MASTERSLAVEMODE_DISABLE;
  check(HAL_TIMEx_MasterConfigSynchronization(&htim4, &sMasterConfig));
}

static void MX_GPIO_Init(void)
{
  GPIO_InitTypeDef GPIO_InitStruct = {0};

  __HAL_RCC_GPIOA_CLK_ENABLE();
  __HAL_RCC_GPIOC_CLK_ENABLE();
  __HAL_RCC_TIM1_CLK_ENABLE();
  __HAL_RCC_TIM2_CLK_ENABLE();
  __HAL_RCC_TIM3_CLK_ENABLE();
  __HAL_RCC_TIM4_CLK_ENABLE();

  GPIO_InitStruct.Pin = B1_Pin;
  GPIO_InitStruct.Mode = GPIO_MODE_INPUT;
  GPIO_InitStruct.Pull = GPIO_NOPULL;
  HAL_GPIO_Init(B1_GPIO_Port, &GPIO_InitStruct);

  GPIO_InitStruct.Mode = GPIO_MODE_AF_PP;
  GPIO_InitStruct.Speed = GPIO_SPEED_FREQ_LOW;
  GPIO_InitStruct.Pin = GPIO_PIN_8;
  GPIO_InitStruct.Alternate = GPIO_AF1_TIM1;
  HAL_GPIO_Init(GPIOA, &GPIO_InitStruct);
  GPIO_InitStruct.Pin = GPIO_PIN_6;
  GPIO_InitStruct.Alternate = GPIO_AF2_TIM3;
  HAL_GPIO_Init(GPIOA, &GPIO_InitStruct);
  GPIO_InitStruct.Pin = GPIO_PIN_0;
  GPIO_InitStruct.Pull = GPIO_PULLDOWN;
  GPIO_InitStruct.Alternate = GPIO_AF1_TIM2;
  HAL_GPIO_Init(GPIOA, &GPIO_InitStruct);
  GPIO_InitStruct.Pin = GPIO_PIN_9;
  GPIO_InitStruct.Pull = GPIO_PULLUP;
  GPIO_InitStruct.Alternate = GPIO_AF1_TIM1;
  HAL_GPIO_Init(GPIOA, &GPIO_InitStruct);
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
  check(HAL_UART_Init(&huart2));
}
