/*
 * CubeMX-style HAL example: Stop and Standby mode.
 *
 *   LD2 (PA5)  on while the CPU runs
 *   B1 (PC13)  wakes the chip from Stop mode (EXTI line 13)
 *
 * Stop mode switches off every clock but the RTC's; SRAM and the outputs
 * keep. An EXTI line wakes the chip: here the RTC wake-up timer after two
 * seconds, or B1. It then runs from the 16 MHz HSI, so SystemClock_Config
 * has to be called again (USART2 would send at the wrong baud rate).
 * Received characters and SysTick do not count while it sleeps.
 *
 * After three times it enters Standby mode for three seconds: SRAM is lost
 * and the program starts again from the reset vector. Only the backup
 * domain remembers how often.
 */
#include <stdio.h>
#include "main.h"

UART_HandleTypeDef huart2;
RTC_HandleTypeDef hrtc;

static volatile int by_button, by_rtc;

static void MX_GPIO_Init(void);
static void MX_USART2_UART_Init(void);
static void MX_RTC_Init(void);

static void check(HAL_StatusTypeDef status)
{
  if (status != HAL_OK)
  {
    Error_Handler();
  }
}

void HAL_GPIO_EXTI_Callback(uint16_t pin)
{
  by_button |= pin == B1_Pin;
}

void HAL_RTCEx_WakeUpTimerEventCallback(RTC_HandleTypeDef *handle)
{
  (void)handle;
  by_rtc = 1;
}

void EXTI15_10_IRQHandler(void)
{
  HAL_GPIO_EXTI_IRQHandler(B1_Pin);
}

void RTC_WKUP_IRQHandler(void)
{
  HAL_RTCEx_WakeUpTimerIRQHandler(&hrtc);
}

static void stop_for(uint32_t seconds)
{
  by_button = by_rtc = 0;
  check(HAL_RTCEx_SetWakeUpTimer_IT(&hrtc, seconds * 2048 - 1, RTC_WAKEUPCLOCK_RTCCLK_DIV16));
  HAL_GPIO_WritePin(LD2_GPIO_Port, LD2_Pin, GPIO_PIN_RESET);
  HAL_SuspendTick();
  HAL_PWR_EnterSTOPMode(PWR_LOWPOWERREGULATOR_ON, PWR_STOPENTRY_WFI);
  /* Awake, on the HSI. */
  uint32_t mhz = HAL_RCC_GetSysClockFreq() / 1000000;
  SystemClock_Config();
  HAL_ResumeTick();
  HAL_GPIO_WritePin(LD2_GPIO_Port, LD2_Pin, GPIO_PIN_SET);
  check(HAL_RTCEx_DeactivateWakeUpTimer(&hrtc));
  printf("woken by %s, running at %lu MHz until SystemClock_Config (%lu MHz)\r\n", by_button ? "B1" : "the RTC",
         (unsigned long)mhz, (unsigned long)(HAL_RCC_GetSysClockFreq() / 1000000));
}

static void standby_for(uint32_t seconds)
{
  check(HAL_RTCEx_SetWakeUpTimer_IT(&hrtc, seconds * 2048 - 1, RTC_WAKEUPCLOCK_RTCCLK_DIV16));
  __HAL_PWR_CLEAR_FLAG(PWR_FLAG_WU); /* a set flag would wake it at once */
  HAL_PWR_EnterSTANDBYMode();
}

int main(void)
{
  HAL_Init();
  SystemClock_Config();
  MX_GPIO_Init();
  MX_USART2_UART_Init();
  int from_standby = __HAL_PWR_GET_FLAG(PWR_FLAG_SB) != 0U;
  __HAL_PWR_CLEAR_FLAG(PWR_FLAG_SB);
  MX_RTC_Init();
  check(HAL_RTCEx_DeactivateWakeUpTimer(&hrtc));

  if (from_standby)
  {
    uint32_t times = HAL_RTCEx_BKUPRead(&hrtc, RTC_BKP_DR0) + 1;
    HAL_RTCEx_BKUPWrite(&hrtc, RTC_BKP_DR0, times);
    printf("started again from Standby mode (%lu)\r\n", (unsigned long)times);
  }
  else
  {
    HAL_RTCEx_BKUPWrite(&hrtc, RTC_BKP_DR0, 0);
    printf("Low power: Stop mode wakes after 2 s or with B1\r\n");
  }

  for (int i = 1; i <= 3; i++)
  {
    HAL_Delay(500);
    printf("Stop mode %d ... ", i);
    fflush(stdout);
    stop_for(2);
  }
  HAL_Delay(500);
  printf("Standby mode for 3 s\r\n");
  standby_for(3);
  while (1) /* not reached */
  {
  }
}

static void MX_GPIO_Init(void)
{
  GPIO_InitTypeDef GPIO_InitStruct = {0};
  __HAL_RCC_GPIOA_CLK_ENABLE();
  __HAL_RCC_GPIOC_CLK_ENABLE();
  HAL_GPIO_WritePin(LD2_GPIO_Port, LD2_Pin, GPIO_PIN_SET);
  GPIO_InitStruct.Pin = LD2_Pin;
  GPIO_InitStruct.Mode = GPIO_MODE_OUTPUT_PP;
  GPIO_InitStruct.Pull = GPIO_NOPULL;
  GPIO_InitStruct.Speed = GPIO_SPEED_FREQ_LOW;
  HAL_GPIO_Init(LD2_GPIO_Port, &GPIO_InitStruct);
  GPIO_InitStruct.Pin = B1_Pin;
  GPIO_InitStruct.Mode = GPIO_MODE_IT_FALLING;
  HAL_GPIO_Init(B1_GPIO_Port, &GPIO_InitStruct);
  HAL_NVIC_SetPriority(EXTI15_10_IRQn, 0, 0);
  HAL_NVIC_EnableIRQ(EXTI15_10_IRQn);
}

/* The RTC on the board's 32.768 kHz crystal (X2): 32768 / 128 / 256 = 1 Hz. */
static void MX_RTC_Init(void)
{
  hrtc.Instance = RTC;
  hrtc.Init.HourFormat = RTC_HOURFORMAT_24;
  hrtc.Init.AsynchPrediv = 127;
  hrtc.Init.SynchPrediv = 255;
  hrtc.Init.OutPut = RTC_OUTPUT_DISABLE;
  hrtc.Init.OutPutPolarity = RTC_OUTPUT_POLARITY_HIGH;
  hrtc.Init.OutPutType = RTC_OUTPUT_TYPE_OPENDRAIN;
  check(HAL_RTC_Init(&hrtc));
}

/* The backup domain keeps its clock selection through resets. */
void HAL_RTC_MspInit(RTC_HandleTypeDef *handle)
{
  RCC_OscInitTypeDef RCC_OscInitStruct = {0};
  RCC_PeriphCLKInitTypeDef PeriphClkInitStruct = {0};
  (void)handle;

  HAL_PWR_EnableBkUpAccess();
  RCC_OscInitStruct.OscillatorType = RCC_OSCILLATORTYPE_LSE;
  RCC_OscInitStruct.LSEState = RCC_LSE_ON;
  RCC_OscInitStruct.PLL.PLLState = RCC_PLL_NONE;
  check(HAL_RCC_OscConfig(&RCC_OscInitStruct));
  PeriphClkInitStruct.PeriphClockSelection = RCC_PERIPHCLK_RTC;
  PeriphClkInitStruct.RTCClockSelection = RCC_RTCCLKSOURCE_LSE;
  check(HAL_RCCEx_PeriphCLKConfig(&PeriphClkInitStruct));
  __HAL_RCC_RTC_ENABLE();
  HAL_NVIC_SetPriority(RTC_WKUP_IRQn, 0, 0);
  HAL_NVIC_EnableIRQ(RTC_WKUP_IRQn);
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
