/*
 * CubeMX-style HAL example: eight inputs on three pins with a 74HC165
 * shift register read over SPI1.
 *
 *   D10 (PB6, GPIO)       PL (SH/LD): low loads D0–D7, high shifts
 *   D13 (PA5, SPI1_SCK)   CP (CLK)
 *   D12 (PA6, SPI1_MISO)  Q7 (QH)
 *   GND → CE (clock always enabled) and DS (no chip behind this one)
 *   D0–D3                 buttons to GND with 10 kΩ pull-ups
 *   D4–D7                 a board number set with wires: 0101 = 5
 *
 * A short low pulse on PL takes a snapshot of all eight inputs. D7 is then
 * already on Q7, and every rising clock edge moves the next one there. SPI
 * mode 0 samples on that same edge, just before the shift, so one byte
 * read MSB first holds Dn in bit n. The chip's Q7 always drives its line:
 * another SPI device cannot share MISO without a buffer in between.
 */
#include <stdio.h>
#include "main.h"

#define PL_PORT GPIOB
#define PL_PIN GPIO_PIN_6

UART_HandleTypeDef huart2;
SPI_HandleTypeDef hspi1;

static void MX_GPIO_Init(void);
static void MX_SPI1_Init(void);
static void MX_USART2_UART_Init(void);

static uint8_t hc165_read(void)
{
  uint8_t v = 0;
  HAL_GPIO_WritePin(PL_PORT, PL_PIN, GPIO_PIN_RESET); /* load D0–D7 */
  HAL_GPIO_WritePin(PL_PORT, PL_PIN, GPIO_PIN_SET);   /* keep them */
  if (HAL_SPI_Receive(&hspi1, &v, 1, 10) != HAL_OK)
  {
    Error_Handler();
  }
  return v;
}

int main(void)
{
  HAL_Init();
  SystemClock_Config();
  MX_GPIO_Init();
  MX_SPI1_Init();
  MX_USART2_UART_Init();
  printf("74HC165 on SPI1 (D13 CP, D12 Q7, D10 PL)\r\n");

  uint8_t shown = hc165_read(), last = shown;
  printf("board number %u\r\n", shown >> 4);
  while (1)
  {
    /* Debounced: a value counts when two readings 10 ms apart agree. */
    uint8_t now = hc165_read();
    if (now == last && now != shown)
    {
      uint8_t changed = now ^ shown;
      for (int i = 0; i < 4; i++)
      {
        if ((changed >> i) & 1)
        {
          printf("button %d %s\r\n", i, (now >> i) & 1 ? "released" : "pressed"); /* pressed = low */
        }
      }
      shown = now;
      printf("D7-D0 ");
      for (int i = 7; i >= 0; i--)
      {
        putchar((now >> i) & 1 ? '1' : '0');
      }
      printf("  0x%02X\r\n", now);
    }
    last = now;
    HAL_Delay(10);
  }
}

/* ------------------------------------------------------- peripherals */

static void MX_GPIO_Init(void)
{
  GPIO_InitTypeDef g = {0};
  __HAL_RCC_GPIOB_CLK_ENABLE();
  HAL_GPIO_WritePin(PL_PORT, PL_PIN, GPIO_PIN_SET);
  g.Pin = PL_PIN;
  g.Mode = GPIO_MODE_OUTPUT_PP;
  g.Pull = GPIO_NOPULL;
  g.Speed = GPIO_SPEED_FREQ_HIGH;
  HAL_GPIO_Init(PL_PORT, &g);
}

static void MX_SPI1_Init(void)
{
  hspi1.Instance = SPI1;
  hspi1.Init.Mode = SPI_MODE_MASTER;
  hspi1.Init.Direction = SPI_DIRECTION_2LINES;
  hspi1.Init.DataSize = SPI_DATASIZE_8BIT;
  hspi1.Init.CLKPolarity = SPI_POLARITY_LOW; /* mode 0: sample, then shift */
  hspi1.Init.CLKPhase = SPI_PHASE_1EDGE;
  hspi1.Init.NSS = SPI_NSS_SOFT;
  hspi1.Init.BaudRatePrescaler = SPI_BAUDRATEPRESCALER_16; /* 5.25 MHz */
  hspi1.Init.FirstBit = SPI_FIRSTBIT_MSB;
  hspi1.Init.TIMode = SPI_TIMODE_DISABLE;
  hspi1.Init.CRCCalculation = SPI_CRCCALCULATION_DISABLE;
  hspi1.Init.CRCPolynomial = 10;
  if (HAL_SPI_Init(&hspi1) != HAL_OK)
  {
    Error_Handler();
  }
}

void HAL_SPI_MspInit(SPI_HandleTypeDef *hspi)
{
  GPIO_InitTypeDef g = {0};
  if (hspi->Instance == SPI1)
  {
    __HAL_RCC_SPI1_CLK_ENABLE();
    __HAL_RCC_GPIOA_CLK_ENABLE();
    /* PA5 = SCK, PA6 = MISO (the 165 has no data input to drive) */
    g.Pin = GPIO_PIN_5 | GPIO_PIN_6;
    g.Mode = GPIO_MODE_AF_PP;
    g.Pull = GPIO_NOPULL;
    g.Speed = GPIO_SPEED_FREQ_VERY_HIGH;
    g.Alternate = GPIO_AF5_SPI1;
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
