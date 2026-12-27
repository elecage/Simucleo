/*
 * CubeMX-style HAL example: sampling at an exact rate. A timer starts every
 * ADC conversion and the DMA stores the results; the CPU only sees finished
 * blocks.
 *
 *   A0 (PA0)   pot wiper, ADC1_IN0
 *   B1 (PC13)  steps the sample rate: 1000 -> 5000 -> 200 Hz
 *
 * TIM3's update event is its TRGO, which ADC1 takes as external trigger
 * (EXTSEL = TIM3_TRGO, rising edge). DMA2 stream 0 copies each result into
 * a circular buffer; at its half and its end an interrupt hands over a
 * block of 100 samples. The time from block to block shows the rate: it
 * does not depend on what the main loop does.
 */
#include <stdio.h>
#include "main.h"

#define BLOCK 100

UART_HandleTypeDef huart2;
ADC_HandleTypeDef hadc1;
DMA_HandleTypeDef hdma_adc1;
TIM_HandleTypeDef htim3;

static uint16_t samples[2 * BLOCK];
static const uint16_t *volatile ready; /* the block just finished */
static volatile uint32_t ready_ms;     /* and when */

static void MX_GPIO_Init(void);
static void MX_DMA_Init(void);
static void MX_ADC1_Init(void);
static void MX_TIM3_Init(void);
static void MX_USART2_UART_Init(void);

static void check(HAL_StatusTypeDef status)
{
  if (status != HAL_OK)
  {
    Error_Handler();
  }
}

void HAL_ADC_ConvHalfCpltCallback(ADC_HandleTypeDef *hadc)
{
  (void)hadc;
  ready = &samples[0];
  ready_ms = HAL_GetTick();
}

void HAL_ADC_ConvCpltCallback(ADC_HandleTypeDef *hadc)
{
  (void)hadc;
  ready = &samples[BLOCK];
  ready_ms = HAL_GetTick();
}

void DMA2_Stream0_IRQHandler(void)
{
  HAL_DMA_IRQHandler(&hdma_adc1);
}

int main(void)
{
  static const uint32_t rates[] = {1000, 5000, 200};
  int r = 0;

  HAL_Init();
  SystemClock_Config();
  MX_GPIO_Init();
  MX_USART2_UART_Init();
  MX_DMA_Init();
  MX_ADC1_Init();
  MX_TIM3_Init();

  printf("ADC timer: TIM3 TRGO starts ADC1 IN0 (A0), DMA stores blocks of %d samples\r\n", BLOCK);
  __HAL_TIM_SET_AUTORELOAD(&htim3, 1000000 / rates[r] - 1);
  /* The ADC waits for triggers from now on; the timer sends them. */
  check(HAL_ADC_Start_DMA(&hadc1, (uint32_t *)samples, 2 * BLOCK));
  check(HAL_TIM_Base_Start(&htim3));

  int was_pressed = 0, skip = 1; /* the first block after a change is mixed */
  uint32_t last = 0;
  while (1)
  {
    if (ready)
    {
      const uint16_t *s = ready;
      ready = NULL;
      uint32_t t = ready_ms;
      uint32_t sum = 0, min = 4095, max = 0;
      for (int i = 0; i < BLOCK; i++)
      {
        sum += s[i];
        min = s[i] < min ? s[i] : min;
        max = s[i] > max ? s[i] : max;
      }
      if (!skip)
      {
        uint32_t mv = sum * 3300 / 4095 / BLOCK;
        printf("%4lu Hz: %d samples in %3lu ms, mean %lu.%03lu V (min %lu, max %lu)\r\n", (unsigned long)rates[r],
               BLOCK, (unsigned long)(t - last), (unsigned long)(mv / 1000), (unsigned long)(mv % 1000),
               (unsigned long)min, (unsigned long)max);
      }
      skip = 0;
      last = t;
    }
    int pressed = HAL_GPIO_ReadPin(B1_GPIO_Port, B1_Pin) == GPIO_PIN_RESET;
    if (pressed && !was_pressed)
    {
      r = (r + 1) % 3;
      __HAL_TIM_SET_AUTORELOAD(&htim3, 1000000 / rates[r] - 1);
      skip = 1;
    }
    was_pressed = pressed;
    HAL_Delay(1);
  }
}

static void MX_ADC1_Init(void)
{
  ADC_ChannelConfTypeDef sConfig = {0};

  hadc1.Instance = ADC1;
  hadc1.Init.ClockPrescaler = ADC_CLOCK_SYNC_PCLK_DIV4;
  hadc1.Init.Resolution = ADC_RESOLUTION_12B;
  hadc1.Init.ScanConvMode = DISABLE;
  hadc1.Init.ContinuousConvMode = DISABLE; /* one conversion per trigger */
  hadc1.Init.DiscontinuousConvMode = DISABLE;
  hadc1.Init.ExternalTrigConvEdge = ADC_EXTERNALTRIGCONVEDGE_RISING;
  hadc1.Init.ExternalTrigConv = ADC_EXTERNALTRIGCONV_T3_TRGO;
  hadc1.Init.DataAlign = ADC_DATAALIGN_RIGHT;
  hadc1.Init.NbrOfConversion = 1;
  hadc1.Init.DMAContinuousRequests = ENABLE; /* go on after the last transfer */
  hadc1.Init.EOCSelection = ADC_EOC_SINGLE_CONV;
  check(HAL_ADC_Init(&hadc1));
  sConfig.Channel = ADC_CHANNEL_0;
  sConfig.Rank = 1;
  sConfig.SamplingTime = ADC_SAMPLETIME_84CYCLES;
  check(HAL_ADC_ConfigChannel(&hadc1, &sConfig));
}

void HAL_ADC_MspInit(ADC_HandleTypeDef *hadc)
{
  if (hadc->Instance == ADC1)
  {
    GPIO_InitTypeDef GPIO_InitStruct = {0};

    __HAL_RCC_ADC1_CLK_ENABLE();
    __HAL_RCC_GPIOA_CLK_ENABLE();
    GPIO_InitStruct.Pin = GPIO_PIN_0;
    GPIO_InitStruct.Mode = GPIO_MODE_ANALOG;
    GPIO_InitStruct.Pull = GPIO_NOPULL;
    HAL_GPIO_Init(GPIOA, &GPIO_InitStruct);

    hdma_adc1.Instance = DMA2_Stream0;
    hdma_adc1.Init.Channel = DMA_CHANNEL_0;
    hdma_adc1.Init.Direction = DMA_PERIPH_TO_MEMORY;
    hdma_adc1.Init.PeriphInc = DMA_PINC_DISABLE;
    hdma_adc1.Init.MemInc = DMA_MINC_ENABLE;
    hdma_adc1.Init.PeriphDataAlignment = DMA_PDATAALIGN_HALFWORD;
    hdma_adc1.Init.MemDataAlignment = DMA_MDATAALIGN_HALFWORD;
    hdma_adc1.Init.Mode = DMA_CIRCULAR;
    hdma_adc1.Init.Priority = DMA_PRIORITY_LOW;
    hdma_adc1.Init.FIFOMode = DMA_FIFOMODE_DISABLE;
    check(HAL_DMA_Init(&hdma_adc1));
    __HAL_LINKDMA(hadc, DMA_Handle, hdma_adc1);
  }
}

/* The sample clock: 1 MHz / (ARR + 1), its update event on TRGO. */
static void MX_TIM3_Init(void)
{
  TIM_MasterConfigTypeDef sMasterConfig = {0};

  htim3.Instance = TIM3;
  htim3.Init.Prescaler = 84 - 1;
  htim3.Init.CounterMode = TIM_COUNTERMODE_UP;
  htim3.Init.Period = 1000 - 1;
  htim3.Init.ClockDivision = TIM_CLOCKDIVISION_DIV1;
  htim3.Init.AutoReloadPreload = TIM_AUTORELOAD_PRELOAD_ENABLE;
  check(HAL_TIM_Base_Init(&htim3));
  sMasterConfig.MasterOutputTrigger = TIM_TRGO_UPDATE;
  sMasterConfig.MasterSlaveMode = TIM_MASTERSLAVEMODE_DISABLE;
  check(HAL_TIMEx_MasterConfigSynchronization(&htim3, &sMasterConfig));
}

static void MX_DMA_Init(void)
{
  __HAL_RCC_DMA2_CLK_ENABLE();
  HAL_NVIC_SetPriority(DMA2_Stream0_IRQn, 1, 0);
  HAL_NVIC_EnableIRQ(DMA2_Stream0_IRQn);
}

static void MX_GPIO_Init(void)
{
  GPIO_InitTypeDef GPIO_InitStruct = {0};

  __HAL_RCC_GPIOC_CLK_ENABLE();
  __HAL_RCC_TIM3_CLK_ENABLE();
  GPIO_InitStruct.Pin = B1_Pin;
  GPIO_InitStruct.Mode = GPIO_MODE_INPUT;
  GPIO_InitStruct.Pull = GPIO_NOPULL;
  HAL_GPIO_Init(B1_GPIO_Port, &GPIO_InitStruct);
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
