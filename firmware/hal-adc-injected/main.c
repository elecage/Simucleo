/*
 * CubeMX-style HAL example: injected conversions at a chosen moment of a
 * PWM period, as motor drives measure their phase currents.
 *
 *   D12 (PA6, TIM3_CH1)  1 kHz PWM, through 1 k to A1
 *   A1 (PA1, ADC1_IN1)   the PWM signal
 *   A0 (PA0, ADC1_IN0)   pot: the duty cycle, 10 to 90 %
 *
 * The main loop converts A1 as a regular channel whenever it comes round
 * (every 730 us, paced by TIM5, as if it had other work) and so meets the
 * high or the low part by chance. TIM3's channel 4 compares at
 * half the high time; its output has no pin but triggers the injected group
 * (JEXTSEL = TIM3_CC4), which interrupts the regular conversion, measures
 * A1 and then A0 and leaves the results in JDR1 and JDR2. That A1 value is
 * the high level every time.
 */
#include <stdio.h>
#include "main.h"

UART_HandleTypeDef huart2;
ADC_HandleTypeDef hadc1;
TIM_HandleTypeDef htim3;
TIM_HandleTypeDef htim5;

/* What the injected group measured since the last report. */
static volatile uint32_t inj_min = 4095, inj_max, inj_count, pot;
static volatile int turn; /* the main loop's next round */

static void MX_GPIO_Init(void);
static void MX_ADC1_Init(void);
static void MX_TIM3_Init(void);
static void MX_TIM5_Init(void);
static void MX_USART2_UART_Init(void);

static void check(HAL_StatusTypeDef status)
{
  if (status != HAL_OK)
  {
    Error_Handler();
  }
}

void ADC_IRQHandler(void)
{
  HAL_ADC_IRQHandler(&hadc1);
}

void TIM5_IRQHandler(void)
{
  HAL_TIM_IRQHandler(&htim5);
}

void HAL_TIM_PeriodElapsedCallback(TIM_HandleTypeDef *htim)
{
  if (htim->Instance == TIM5)
  {
    turn = 1;
  }
}

void HAL_ADCEx_InjectedConvCpltCallback(ADC_HandleTypeDef *hadc)
{
  uint32_t a1 = HAL_ADCEx_InjectedGetValue(hadc, ADC_INJECTED_RANK_1);
  pot = HAL_ADCEx_InjectedGetValue(hadc, ADC_INJECTED_RANK_2);
  inj_min = a1 < inj_min ? a1 : inj_min;
  inj_max = a1 > inj_max ? a1 : inj_max;
  inj_count++;
}

int main(void)
{
  HAL_Init();
  SystemClock_Config();
  MX_GPIO_Init();
  MX_USART2_UART_Init();
  MX_ADC1_Init();
  MX_TIM3_Init();
  MX_TIM5_Init();

  printf("Injected ADC: TIM3_CC4 samples A1 in the middle of the PWM's high time\r\n");
  check(HAL_ADCEx_InjectedStart_IT(&hadc1));
  check(HAL_TIM_PWM_Start(&htim3, TIM_CHANNEL_1));
  check(HAL_TIM_PWM_Start(&htim3, TIM_CHANNEL_4));

  check(HAL_TIM_Base_Start_IT(&htim5));

  uint32_t last = HAL_GetTick();
  uint32_t sum = 0, n = 0, min = 4095, max = 0;
  while (1)
  {
    while (!turn)
    {
      __WFI();
    }
    turn = 0;
    check(HAL_ADC_Start(&hadc1));
    check(HAL_ADC_PollForConversion(&hadc1, 10));
    uint32_t v = HAL_ADC_GetValue(&hadc1);
    sum += v;
    n++;
    min = v < min ? v : min;
    max = v > max ? v : max;

    if (HAL_GetTick() - last >= 500)
    {
      last += 500;
      uint32_t duty = 100 + pot * 800 / 4095;
      printf("duty %2lu %% | regular: %lu to %lu, mean %lu | injected: %lu to %lu (%lu)\r\n",
             (unsigned long)(__HAL_TIM_GET_COMPARE(&htim3, TIM_CHANNEL_1) / 10), (unsigned long)min,
             (unsigned long)max, (unsigned long)(sum / n), (unsigned long)inj_min, (unsigned long)inj_max,
             (unsigned long)inj_count);
      __HAL_TIM_SET_COMPARE(&htim3, TIM_CHANNEL_1, duty);
      __HAL_TIM_SET_COMPARE(&htim3, TIM_CHANNEL_4, duty / 2);
      sum = n = max = 0;
      min = 4095;
      __disable_irq();
      inj_min = 4095;
      inj_max = inj_count = 0;
      __enable_irq();
    }
  }
}

static void MX_TIM5_Init(void)
{
  __HAL_RCC_TIM5_CLK_ENABLE();
  htim5.Instance = TIM5;
  htim5.Init.Prescaler = 84 - 1; /* 1 MHz */
  htim5.Init.CounterMode = TIM_COUNTERMODE_UP;
  htim5.Init.Period = 730 - 1;
  htim5.Init.ClockDivision = TIM_CLOCKDIVISION_DIV1;
  htim5.Init.AutoReloadPreload = TIM_AUTORELOAD_PRELOAD_DISABLE;
  check(HAL_TIM_Base_Init(&htim5));
  HAL_NVIC_SetPriority(TIM5_IRQn, 5, 0);
  HAL_NVIC_EnableIRQ(TIM5_IRQn);
}

static void MX_ADC1_Init(void)
{
  ADC_ChannelConfTypeDef sConfig = {0};
  ADC_InjectionConfTypeDef sConfigInjected = {0};

  __HAL_RCC_ADC1_CLK_ENABLE();
  hadc1.Instance = ADC1;
  hadc1.Init.ClockPrescaler = ADC_CLOCK_SYNC_PCLK_DIV4;
  hadc1.Init.Resolution = ADC_RESOLUTION_12B;
  hadc1.Init.ScanConvMode = ENABLE;
  hadc1.Init.ContinuousConvMode = DISABLE;
  hadc1.Init.DiscontinuousConvMode = DISABLE;
  hadc1.Init.ExternalTrigConvEdge = ADC_EXTERNALTRIGCONVEDGE_NONE;
  hadc1.Init.ExternalTrigConv = ADC_SOFTWARE_START;
  hadc1.Init.DataAlign = ADC_DATAALIGN_RIGHT;
  hadc1.Init.NbrOfConversion = 1;
  hadc1.Init.DMAContinuousRequests = DISABLE;
  hadc1.Init.EOCSelection = ADC_EOC_SINGLE_CONV;
  check(HAL_ADC_Init(&hadc1));

  sConfig.Channel = ADC_CHANNEL_1;
  sConfig.Rank = 1;
  sConfig.SamplingTime = ADC_SAMPLETIME_84CYCLES;
  check(HAL_ADC_ConfigChannel(&hadc1, &sConfig));

  sConfigInjected.InjectedNbrOfConversion = 2;
  sConfigInjected.InjectedSamplingTime = ADC_SAMPLETIME_15CYCLES;
  sConfigInjected.ExternalTrigInjecConvEdge = ADC_EXTERNALTRIGINJECCONVEDGE_RISING;
  sConfigInjected.ExternalTrigInjecConv = ADC_EXTERNALTRIGINJECCONV_T3_CC4;
  sConfigInjected.AutoInjectedConv = DISABLE;
  sConfigInjected.InjectedDiscontinuousConvMode = DISABLE;
  sConfigInjected.InjectedOffset = 0;
  sConfigInjected.InjectedChannel = ADC_CHANNEL_1;
  sConfigInjected.InjectedRank = ADC_INJECTED_RANK_1;
  check(HAL_ADCEx_InjectedConfigChannel(&hadc1, &sConfigInjected));
  sConfigInjected.InjectedChannel = ADC_CHANNEL_0;
  sConfigInjected.InjectedRank = ADC_INJECTED_RANK_2;
  check(HAL_ADCEx_InjectedConfigChannel(&hadc1, &sConfigInjected));
  HAL_NVIC_SetPriority(ADC_IRQn, 0, 0);
  HAL_NVIC_EnableIRQ(ADC_IRQn);
}

static void MX_TIM3_Init(void)
{
  TIM_OC_InitTypeDef sConfigOC = {0};

  __HAL_RCC_TIM3_CLK_ENABLE();
  htim3.Instance = TIM3;
  htim3.Init.Prescaler = 84 - 1; /* 1 MHz */
  htim3.Init.CounterMode = TIM_COUNTERMODE_UP;
  htim3.Init.Period = 1000 - 1;
  htim3.Init.ClockDivision = TIM_CLOCKDIVISION_DIV1;
  htim3.Init.AutoReloadPreload = TIM_AUTORELOAD_PRELOAD_ENABLE;
  check(HAL_TIM_PWM_Init(&htim3));
  sConfigOC.OCMode = TIM_OCMODE_PWM1;
  sConfigOC.Pulse = 300;
  sConfigOC.OCPolarity = TIM_OCPOLARITY_HIGH;
  sConfigOC.OCFastMode = TIM_OCFAST_DISABLE;
  check(HAL_TIM_PWM_ConfigChannel(&htim3, &sConfigOC, TIM_CHANNEL_1));
  sConfigOC.OCMode = TIM_OCMODE_PWM2; /* rises at the compare value */
  sConfigOC.Pulse = 150;
  check(HAL_TIM_PWM_ConfigChannel(&htim3, &sConfigOC, TIM_CHANNEL_4));
}

static void MX_GPIO_Init(void)
{
  GPIO_InitTypeDef GPIO_InitStruct = {0};
  __HAL_RCC_GPIOA_CLK_ENABLE();
  GPIO_InitStruct.Pin = GPIO_PIN_0 | GPIO_PIN_1;
  GPIO_InitStruct.Mode = GPIO_MODE_ANALOG;
  GPIO_InitStruct.Pull = GPIO_NOPULL;
  HAL_GPIO_Init(GPIOA, &GPIO_InitStruct);
  GPIO_InitStruct.Pin = GPIO_PIN_6;
  GPIO_InitStruct.Mode = GPIO_MODE_AF_PP;
  GPIO_InitStruct.Speed = GPIO_SPEED_FREQ_LOW;
  GPIO_InitStruct.Alternate = GPIO_AF2_TIM3;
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
  if (HAL_UART_Init(&huart2) != HAL_OK)
  {
    Error_Handler();
  }
}
