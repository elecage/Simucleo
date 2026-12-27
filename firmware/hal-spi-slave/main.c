/*
 * CubeMX-style HAL example: SPI master and slave on one board. SPI1 is the
 * master and SPI2 the slave; four jumper wires join them.
 *
 *   PB6  (D10, GPIO)      → PB12 (SPI2_NSS)   chip select, active low
 *   PA5  (D13, SPI1_SCK)  → PB13 (SPI2_SCK)
 *   PA6  (D12, SPI1_MISO) ← PB14 (SPI2_MISO)
 *   PA7  (D11, SPI1_MOSI) → PB15 (SPI2_MOSI)
 *
 * SPI is an exchange: while the master sends four bytes, the slave sends
 * four back. The slave cannot start a transfer, so it has to be ready
 * before the master pulls NSS low: HAL_SPI_TransmitReceive_IT() fills its
 * transmit buffer and waits. What it answers is about the transfer before
 * (it does not know the new command yet).
 *
 * Both sides add a CRC-8 to the data. Hold B1 to give the slave another
 * polynomial: the data still arrive, but the check fails on both sides.
 */
#include <stdio.h>
#include "main.h"

#define CS_PORT GPIOB
#define CS_PIN GPIO_PIN_6
#define LEN 4

UART_HandleTypeDef huart2;
SPI_HandleTypeDef hspi1; /* master */
SPI_HandleTypeDef hspi2; /* slave */

static volatile uint8_t slave_done, slave_error;

static void MX_GPIO_Init(void);
static void MX_SPI1_Init(void);
static void MX_SPI2_Init(uint32_t polynomial);
static void MX_USART2_UART_Init(void);

static void print_bytes(const char *name, const uint8_t *p)
{
  printf("%s %02X %02X %02X %02X", name, p[0], p[1], p[2], p[3]);
}

int main(void)
{
  HAL_Init();
  SystemClock_Config();
  MX_GPIO_Init();
  MX_SPI1_Init();
  MX_USART2_UART_Init();
  printf("SPI1 (master) and SPI2 (slave) on one board\r\n");

  uint8_t count = 0;
  uint8_t slave_tx[LEN] = {0x51, 0x52, 0x53, 0x54}, slave_rx[LEN];
  while (1)
  {
    /* The slave first: ready before the master starts the clock. */
    int pressed = HAL_GPIO_ReadPin(GPIOC, GPIO_PIN_13) == GPIO_PIN_RESET;
    MX_SPI2_Init(pressed ? 0x31 : 0x07);
    slave_done = slave_error = 0;
    HAL_SPI_TransmitReceive_IT(&hspi2, slave_tx, slave_rx, LEN);

    uint8_t master_tx[LEN] = {0xC0, count, (uint8_t)~count, 0x0D}, master_rx[LEN];
    HAL_GPIO_WritePin(CS_PORT, CS_PIN, GPIO_PIN_RESET);
    HAL_StatusTypeDef st = HAL_SPI_TransmitReceive(&hspi1, master_tx, master_rx, LEN, 10);
    HAL_GPIO_WritePin(CS_PORT, CS_PIN, GPIO_PIN_SET);
    uint32_t t0 = HAL_GetTick();
    while (!slave_done && !slave_error && HAL_GetTick() - t0 < 10)
    {
    }

    print_bytes("slave got", slave_rx);
    printf(" CRC %s | ", slave_error ? "error" : "ok");
    print_bytes("master got", master_rx);
    printf(" CRC %s\r\n", st == HAL_OK ? "ok" : "error");

    /* The next answer: what came in, each byte plus one. */
    for (int i = 0; i < LEN; i++)
    {
      slave_tx[i] = slave_rx[i] + 1;
    }
    count++;
    HAL_Delay(500);
  }
}

void HAL_SPI_TxRxCpltCallback(SPI_HandleTypeDef *hspi)
{
  if (hspi->Instance == SPI2)
  {
    slave_done = 1;
  }
}

void HAL_SPI_ErrorCallback(SPI_HandleTypeDef *hspi)
{
  if (hspi->Instance == SPI2)
  {
    slave_error = 1;
  }
}

void SPI2_IRQHandler(void)
{
  HAL_SPI_IRQHandler(&hspi2);
}

/* ------------------------------------------------------- peripherals */

static void MX_GPIO_Init(void)
{
  GPIO_InitTypeDef g = {0};
  __HAL_RCC_GPIOB_CLK_ENABLE();
  __HAL_RCC_GPIOC_CLK_ENABLE();
  HAL_GPIO_WritePin(CS_PORT, CS_PIN, GPIO_PIN_SET);
  g.Pin = CS_PIN;
  g.Mode = GPIO_MODE_OUTPUT_PP;
  g.Pull = GPIO_NOPULL;
  g.Speed = GPIO_SPEED_FREQ_HIGH;
  HAL_GPIO_Init(CS_PORT, &g);
  g.Pin = GPIO_PIN_13; /* B1 */
  g.Mode = GPIO_MODE_INPUT;
  HAL_GPIO_Init(GPIOC, &g);
}

static void MX_SPI1_Init(void)
{
  hspi1.Instance = SPI1;
  hspi1.Init.Mode = SPI_MODE_MASTER;
  hspi1.Init.Direction = SPI_DIRECTION_2LINES;
  hspi1.Init.DataSize = SPI_DATASIZE_8BIT;
  hspi1.Init.CLKPolarity = SPI_POLARITY_LOW;
  hspi1.Init.CLKPhase = SPI_PHASE_1EDGE;
  hspi1.Init.NSS = SPI_NSS_SOFT;
  hspi1.Init.BaudRatePrescaler = SPI_BAUDRATEPRESCALER_128; /* 656 kHz: the slave's interrupt keeps up */
  hspi1.Init.FirstBit = SPI_FIRSTBIT_MSB;
  hspi1.Init.TIMode = SPI_TIMODE_DISABLE;
  hspi1.Init.CRCCalculation = SPI_CRCCALCULATION_ENABLE;
  hspi1.Init.CRCPolynomial = 0x07;
  if (HAL_SPI_Init(&hspi1) != HAL_OK)
  {
    Error_Handler();
  }
}

static void MX_SPI2_Init(uint32_t polynomial)
{
  hspi2.Instance = SPI2;
  hspi2.Init = hspi1.Init; /* mode, frame and CRC have to be the same … */
  hspi2.Init.Mode = SPI_MODE_SLAVE; /* … but the clock comes from the master */
  hspi2.Init.NSS = SPI_NSS_HARD_INPUT;
  hspi2.Init.CRCPolynomial = polynomial;
  if (HAL_SPI_Init(&hspi2) != HAL_OK)
  {
    Error_Handler();
  }
}

void HAL_SPI_MspInit(SPI_HandleTypeDef *hspi)
{
  GPIO_InitTypeDef g = {0};
  g.Mode = GPIO_MODE_AF_PP;
  g.Pull = GPIO_NOPULL;
  g.Speed = GPIO_SPEED_FREQ_VERY_HIGH;
  g.Alternate = GPIO_AF5_SPI1;
  if (hspi->Instance == SPI1)
  {
    __HAL_RCC_SPI1_CLK_ENABLE();
    __HAL_RCC_GPIOA_CLK_ENABLE();
    g.Pin = GPIO_PIN_5 | GPIO_PIN_6 | GPIO_PIN_7;
    HAL_GPIO_Init(GPIOA, &g);
  }
  else if (hspi->Instance == SPI2)
  {
    __HAL_RCC_SPI2_CLK_ENABLE();
    __HAL_RCC_GPIOB_CLK_ENABLE();
    g.Pin = GPIO_PIN_12 | GPIO_PIN_13 | GPIO_PIN_14 | GPIO_PIN_15;
    g.Alternate = GPIO_AF5_SPI2;
    HAL_GPIO_Init(GPIOB, &g);
    HAL_NVIC_SetPriority(SPI2_IRQn, 0, 0);
    HAL_NVIC_EnableIRQ(SPI2_IRQn);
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
