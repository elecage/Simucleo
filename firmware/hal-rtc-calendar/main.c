/*
 * CubeMX-style HAL example: the chip's own real-time clock.
 *
 *   B1 (PC13)  timestamp: the RTC stores the time of the press by itself
 *   B2         reset: the clock goes on, the backup registers keep
 *
 * The RTC runs from the 32.768 kHz crystal in the backup domain, which a
 * reset does not touch. A value in backup register 0 tells a first start
 * (the time has to be set) from a restart (it must not be). The wake-up
 * timer interrupts once a second to print the time, alarm A at second 10
 * of every minute.
 */
#include <stdio.h>
#include "main.h"

#define RTC_IS_SET 0x32F2

UART_HandleTypeDef huart2;
RTC_HandleTypeDef hrtc;

static volatile int tick, alarm;

static void MX_USART2_UART_Init(void);
static void MX_RTC_Init(void);

static void check(HAL_StatusTypeDef status)
{
  if (status != HAL_OK)
  {
    Error_Handler();
  }
}

void HAL_RTCEx_WakeUpTimerEventCallback(RTC_HandleTypeDef *handle)
{
  (void)handle;
  tick = 1;
}

void HAL_RTC_AlarmAEventCallback(RTC_HandleTypeDef *handle)
{
  (void)handle;
  alarm = 1;
}

void RTC_WKUP_IRQHandler(void)
{
  HAL_RTCEx_WakeUpTimerIRQHandler(&hrtc);
}

void RTC_Alarm_IRQHandler(void)
{
  HAL_RTC_AlarmIRQHandler(&hrtc);
}

static void set_clock(void)
{
  RTC_TimeTypeDef time = {.Hours = 9, .Minutes = 0, .Seconds = 5};
  RTC_DateTypeDef date = {.Year = 26, .Month = RTC_MONTH_MARCH, .Date = 2, .WeekDay = RTC_WEEKDAY_MONDAY};
  check(HAL_RTC_SetTime(&hrtc, &time, RTC_FORMAT_BIN));
  check(HAL_RTC_SetDate(&hrtc, &date, RTC_FORMAT_BIN));
}

/* Every minute, when the seconds are 10. */
static void set_alarm(void)
{
  RTC_AlarmTypeDef a = {0};
  a.Alarm = RTC_ALARM_A;
  a.AlarmTime.Seconds = 10;
  a.AlarmMask = RTC_ALARMMASK_DATEWEEKDAY | RTC_ALARMMASK_HOURS | RTC_ALARMMASK_MINUTES;
  a.AlarmSubSecondMask = RTC_ALARMSUBSECONDMASK_ALL;
  a.AlarmDateWeekDaySel = RTC_ALARMDATEWEEKDAYSEL_DATE;
  a.AlarmDateWeekDay = 1;
  check(HAL_RTC_SetAlarm_IT(&hrtc, &a, RTC_FORMAT_BIN));
}

int main(void)
{
  static const char *const days[] = {"", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat", "Sun"};

  HAL_Init();
  SystemClock_Config();
  MX_USART2_UART_Init();
  MX_RTC_Init();

  uint32_t starts = HAL_RTCEx_BKUPRead(&hrtc, RTC_BKP_DR1) + 1;
  if (HAL_RTCEx_BKUPRead(&hrtc, RTC_BKP_DR0) != RTC_IS_SET)
  {
    starts = 1;
    set_clock();
    HAL_RTCEx_BKUPWrite(&hrtc, RTC_BKP_DR0, RTC_IS_SET);
    printf("RTC: first start, time set\r\n");
  }
  else
  {
    printf("RTC: start %lu, the clock kept running\r\n", (unsigned long)starts);
  }
  HAL_RTCEx_BKUPWrite(&hrtc, RTC_BKP_DR1, starts);

  set_alarm();
  check(HAL_RTCEx_SetWakeUpTimer_IT(&hrtc, 0, RTC_WAKEUPCLOCK_CK_SPRE_16BITS)); /* 1 s */
  check(HAL_RTCEx_SetTimeStamp(&hrtc, RTC_TIMESTAMPEDGE_FALLING, RTC_TIMESTAMPPIN_DEFAULT));

  while (1)
  {
    RTC_TimeTypeDef t;
    RTC_DateTypeDef d;
    if (tick)
    {
      tick = 0;
      /* Reading the time freezes the date registers until they are read:
         always read both, the time first. */
      check(HAL_RTC_GetTime(&hrtc, &t, RTC_FORMAT_BIN));
      check(HAL_RTC_GetDate(&hrtc, &d, RTC_FORMAT_BIN));
      printf("20%02d-%02d-%02d %s %02d:%02d:%02d\r\n", d.Year, d.Month, d.Date, days[d.WeekDay], t.Hours, t.Minutes,
             t.Seconds);
    }
    if (alarm)
    {
      alarm = 0;
      printf("alarm A: second 10\r\n");
    }
    if (__HAL_RTC_TIMESTAMP_GET_FLAG(&hrtc, RTC_FLAG_TSF) != 0U)
    {
      check(HAL_RTCEx_GetTimeStamp(&hrtc, &t, &d, RTC_FORMAT_BIN));
      unsigned ms = (unsigned)((255 - t.SubSeconds) * 1000 / 256);
      printf("timestamp: B1 pressed at %02d:%02d:%02d.%03u\r\n", t.Hours, t.Minutes, t.Seconds, ms);
    }
    __WFI();
  }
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
  HAL_NVIC_SetPriority(RTC_Alarm_IRQn, 0, 0);
  HAL_NVIC_EnableIRQ(RTC_Alarm_IRQn);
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
