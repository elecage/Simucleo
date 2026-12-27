/*
 * CubeMX-style HAL example: the window watchdog, and a CRC to trust what
 * is left after its reset.
 *
 *   LD2 (PA5)  toggles with every refresh
 *   B1 (PC13)  makes a mistake: by turns a refresh too late and too early
 *
 * WWDG counts PCLK1 / 4096 / 8 (0.78 ms a step) from 0x7F down and resets
 * the chip at 0x3F, 49.9 ms later. A refresh is only allowed below the
 * window value 0x50, that is 36.7 ms after the last one. A program that
 * runs away and refreshes all the time is caught as well, which the
 * independent watchdog cannot do.
 *
 * One step before the reset the early wake-up interrupt comes: just enough
 * time to save a record. It goes to backup registers with its CRC-32, and
 * the next start only believes it if the CRC fits.
 */
#include <stdio.h>
#include "main.h"

UART_HandleTypeDef huart2;
WWDG_HandleTypeDef hwwdg;
CRC_HandleTypeDef hcrc;

static uint32_t refreshes;

static void MX_GPIO_Init(void);
static void MX_USART2_UART_Init(void);

static void check(HAL_StatusTypeDef status)
{
  if (status != HAL_OK)
  {
    Error_Handler();
  }
}

void WWDG_IRQHandler(void)
{
  HAL_WWDG_IRQHandler(&hwwdg);
}

/* 0.78 ms are left. */
void HAL_WWDG_EarlyWakeupCallback(WWDG_HandleTypeDef *handle)
{
  uint32_t record[2] = {refreshes, HAL_GetTick()};
  (void)handle;
  RTC->BKP1R = record[0];
  RTC->BKP2R = record[1];
  RTC->BKP3R = HAL_CRC_Calculate(&hcrc, record, 2);
}

static void report_last_reset(void)
{
  if (!__HAL_RCC_GET_FLAG(RCC_FLAG_WWDGRST))
  {
    printf("WWDG: refresh every 40 ms, allowed from 36.7 to 49.9 ms\r\n");
    RTC->BKP0R = 0;
  }
  else
  {
    uint32_t record[2] = {RTC->BKP1R, RTC->BKP2R};
    if (RTC->BKP3R == HAL_CRC_Calculate(&hcrc, record, 2))
    {
      printf("reset by WWDG: too late, after %lu refreshes in %lu ms (CRC ok)\r\n", (unsigned long)record[0],
             (unsigned long)record[1]);
    }
    else
    {
      printf("reset by WWDG: too early, no record saved\r\n");
    }
  }
  RTC->BKP3R = 0;
  __HAL_RCC_CLEAR_RESET_FLAGS();
}

int main(void)
{
  HAL_Init();
  SystemClock_Config();
  MX_GPIO_Init();
  MX_USART2_UART_Init();
  HAL_PWR_EnableBkUpAccess();
  __HAL_RCC_CRC_CLK_ENABLE();
  hcrc.Instance = CRC;
  check(HAL_CRC_Init(&hcrc));
  report_last_reset();

  __HAL_RCC_WWDG_CLK_ENABLE();
  HAL_NVIC_SetPriority(WWDG_IRQn, 0, 0);
  HAL_NVIC_EnableIRQ(WWDG_IRQn);
  hwwdg.Instance = WWDG;
  hwwdg.Init.Prescaler = WWDG_PRESCALER_8;
  hwwdg.Init.Window = 0x50;
  hwwdg.Init.Counter = 0x7F;
  hwwdg.Init.EWIMode = WWDG_EWI_ENABLE;
  check(HAL_WWDG_Init(&hwwdg)); /* only a reset stops it now */

  while (1)
  {
    HAL_Delay(39); /* 39 to 40 ms */
    if (HAL_GPIO_ReadPin(B1_GPIO_Port, B1_Pin) == GPIO_PIN_RESET)
    {
      RTC->BKP0R ^= 1;
      if (RTC->BKP0R)
      {
        while (1) /* hangs: the refresh comes too late */
        {
        }
      }
      HAL_WWDG_Refresh(&hwwdg);
      HAL_Delay(5); /* and once more, still above the window */
    }
    check(HAL_WWDG_Refresh(&hwwdg));
    refreshes++;
    HAL_GPIO_TogglePin(LD2_GPIO_Port, LD2_Pin);
  }
}

static void MX_GPIO_Init(void)
{
  GPIO_InitTypeDef GPIO_InitStruct = {0};
  __HAL_RCC_GPIOA_CLK_ENABLE();
  __HAL_RCC_GPIOC_CLK_ENABLE();
  GPIO_InitStruct.Pin = LD2_Pin;
  GPIO_InitStruct.Mode = GPIO_MODE_OUTPUT_PP;
  GPIO_InitStruct.Pull = GPIO_NOPULL;
  GPIO_InitStruct.Speed = GPIO_SPEED_FREQ_LOW;
  HAL_GPIO_Init(LD2_GPIO_Port, &GPIO_InitStruct);
  GPIO_InitStruct.Pin = B1_Pin;
  GPIO_InitStruct.Mode = GPIO_MODE_INPUT;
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
  if (HAL_UART_Init(&huart2) != HAL_OK)
  {
    Error_Handler();
  }
}
