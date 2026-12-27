/*
 * CubeMX-style HAL example: I2C with DMA. A display frame takes 24 ms on the
 * bus; the DMA sends it while the CPU does something else.
 *
 *   D15 (PB8, I2C1_SCL), D14 (PB9, I2C1_SDA) at 400 kHz
 *     SSD1306 128x64 OLED  0x3C   DMA1 stream 6 (I2C1_TX, channel 1)
 *     DS3231 RTC           0x68   DMA1 stream 0 (I2C1_RX, channel 1)
 *   B1 (PC13)  switches between DMA and polling
 *
 * "CPU free" compares how far a counter gets while frames go out with how
 * far it gets without any. Polling leaves nothing: the HAL function only
 * returns when the last byte is gone.
 */
#include <stdio.h>
#include <string.h>
#include "main.h"

#define OLED_ADDR (0x3C << 1)
#define RTC_ADDR  (0x68 << 1)

UART_HandleTypeDef huart2;
I2C_HandleTypeDef hi2c1;
DMA_HandleTypeDef hdma_i2c1_tx;
DMA_HandleTypeDef hdma_i2c1_rx;

extern const uint8_t font5x7[95][5];
/* A frame as it goes over the bus: the control byte, then the pages. */
static struct
{
  uint8_t control;
  uint8_t data[8][128];
} frame = {.control = 0x40};
#define fb frame.data

static volatile int busy; /* a DMA transfer is under way */

static void MX_GPIO_Init(void);
static void MX_DMA_Init(void);
static void MX_USART2_UART_Init(void);
static void MX_I2C1_Init(void);

static void check(HAL_StatusTypeDef status)
{
  if (status != HAL_OK)
  {
    Error_Handler();
  }
}

/* ------------------------------------------------------- interrupts */

void DMA1_Stream0_IRQHandler(void)
{
  HAL_DMA_IRQHandler(&hdma_i2c1_rx);
}

void DMA1_Stream6_IRQHandler(void)
{
  HAL_DMA_IRQHandler(&hdma_i2c1_tx);
}

void I2C1_EV_IRQHandler(void)
{
  HAL_I2C_EV_IRQHandler(&hi2c1);
}

void I2C1_ER_IRQHandler(void)
{
  HAL_I2C_ER_IRQHandler(&hi2c1);
}

void HAL_I2C_MasterTxCpltCallback(I2C_HandleTypeDef *hi2c)
{
  (void)hi2c;
  busy = 0;
}

void HAL_I2C_MemRxCpltCallback(I2C_HandleTypeDef *hi2c)
{
  (void)hi2c;
  busy = 0;
}

/* ---------------------------------------------------------- SSD1306 */

static void oled_cmds(const uint8_t *cmds, uint16_t n)
{
  uint8_t buf[32];
  buf[0] = 0x00; /* control byte: commands follow */
  memcpy(buf + 1, cmds, n);
  if (HAL_I2C_Master_Transmit(&hi2c1, OLED_ADDR, buf, n + 1, 100) != HAL_OK)
  {
    Error_Handler();
  }
}

static void oled_init(void)
{
  static const uint8_t init[] = {
    0xAE,       /* display off */
    0xD5, 0x80, /* clock divide */
    0xA8, 0x3F, /* multiplex: 64 rows */
    0xD3, 0x00, /* display offset */
    0x40,       /* start line 0 */
    0x8D, 0x14, /* charge pump on */
    0x20, 0x00, /* horizontal addressing */
    0xA1,       /* segment remap: column 127 = SEG0 */
    0xC8,       /* COM scan from the bottom */
    0xDA, 0x12, /* COM pins */
    0x81, 0xCF, /* contrast */
    0xD9, 0xF1, /* pre-charge */
    0xDB, 0x40, /* VCOMH */
    0xA4,       /* show RAM */
    0xA6,       /* normal (not inverted) */
    0xAF,       /* display on */
  };
  oled_cmds(init, sizeof init);
}

/* Send the whole frame, with the DMA or by polling. */
static void oled_flush(int dma)
{
  static const uint8_t window[] = {0x21, 0, 127, 0x22, 0, 7};
  oled_cmds(window, sizeof window);
  if (dma)
  {
    busy = 1;
    check(HAL_I2C_Master_Transmit_DMA(&hi2c1, OLED_ADDR, (uint8_t *)&frame, sizeof frame));
  }
  else
  {
    check(HAL_I2C_Master_Transmit(&hi2c1, OLED_ADDR, (uint8_t *)&frame, sizeof frame, 100));
  }
}

static void pixel(int x, int y)
{
  if (x >= 0 && x < 128 && y >= 0 && y < 64)
  {
    fb[y / 8][x] |= 1 << (y % 8);
  }
}

/* Text at (x, y), each font pixel drawn as scale × scale. */
static void text(int x, int y, const char *s, int scale)
{
  for (; *s; s++, x += 6 * scale)
  {
    char c = (*s < 0x20 || *s > 0x7E) ? '?' : *s;
    for (int col = 0; col < 5; col++)
    {
      uint8_t bits = font5x7[c - 0x20][col];
      for (int row = 0; row < 7; row++)
      {
        if (bits & (1 << row))
        {
          for (int dx = 0; dx < scale; dx++)
            for (int dy = 0; dy < scale; dy++)
              pixel(x + col * scale + dx, y + row * scale + dy);
        }
      }
    }
  }
}

/* ------------------------------------------------------------- main */

/* The CPU's other work: count until the transfer is done (or to `limit`). */
static uint32_t work_while_busy(uint32_t limit)
{
  uint32_t n = 0;
  while (busy)
  {
    if (++n == limit)
    {
      busy = 0;
    }
  }
  return n;
}

/* How far it counts in a millisecond. */
static uint32_t per_ms;

static void calibrate(void)
{
  DWT->CTRL |= DWT_CTRL_CYCCNTENA_Msk;
  uint32_t start = DWT->CYCCNT;
  busy = 1;
  work_while_busy(20000);
  per_ms = 20000 * (SystemCoreClock / 1000) / (DWT->CYCCNT - start);
}

int main(void)
{
  HAL_Init();
  SystemClock_Config();
  MX_GPIO_Init();
  MX_DMA_Init();
  MX_USART2_UART_Init();
  MX_I2C1_Init();
  CoreDebug->DEMCR |= CoreDebug_DEMCR_TRCENA_Msk;
  calibrate();
  oled_init();
  printf("OLED over I2C at 400 kHz: B1 switches between DMA and polling\r\n");

  int dma = 1, was_pressed = 0;
  int x = 10, dx = 3;
  uint32_t frames = 0, counted = 0, last = HAL_GetTick();
  static uint8_t clock[3]; /* seconds, minutes, hours in BCD */
  while (1)
  {
    memset(fb, 0, sizeof fb);
    char line[24];
    snprintf(line, sizeof line, "%02X:%02X:%02X", clock[2] & 0x3F, clock[1], clock[0]);
    text(16, 4, line, 2);
    text(4, 54, dma ? "DMA" : "polling", 1);
    for (int i = 0; i < 8; i++)
      for (int j = 0; j < 8; j++)
        pixel(x + i, 32 + j);
    x += dx;
    dx = x <= 2 || x >= 117 ? -dx : dx;

    oled_flush(dma);
    counted += work_while_busy(0xFFFFFFFF);
    busy = dma;
    if (dma)
    {
      check(HAL_I2C_Mem_Read_DMA(&hi2c1, RTC_ADDR, 0x00, I2C_MEMADD_SIZE_8BIT, clock, sizeof clock));
    }
    else
    {
      check(HAL_I2C_Mem_Read(&hi2c1, RTC_ADDR, 0x00, I2C_MEMADD_SIZE_8BIT, clock, sizeof clock, 100));
    }
    counted += work_while_busy(0xFFFFFFFF);
    frames++;

    int pressed = HAL_GPIO_ReadPin(B1_GPIO_Port, B1_Pin) == GPIO_PIN_RESET;
    uint32_t now = HAL_GetTick();
    if (now - last >= 1000 || (pressed && !was_pressed))
    {
      uint32_t ms = now - last;
      if (ms >= 1000)
      {
        printf("%-7s %02X:%02X:%02X  %lu frames/s, CPU free %lu %%\r\n", dma ? "DMA" : "polling", clock[2] & 0x3F,
               clock[1], clock[0], (unsigned long)(frames * 1000 / ms),
               (unsigned long)(counted / per_ms * 100 / ms));
      }
      dma ^= pressed && !was_pressed;
      frames = counted = 0;
      last = HAL_GetTick();
    }
    was_pressed = pressed;
  }
}

static void MX_I2C1_Init(void)
{
  hi2c1.Instance = I2C1;
  hi2c1.Init.ClockSpeed = 400000;
  hi2c1.Init.DutyCycle = I2C_DUTYCYCLE_2;
  hi2c1.Init.OwnAddress1 = 0;
  hi2c1.Init.AddressingMode = I2C_ADDRESSINGMODE_7BIT;
  hi2c1.Init.DualAddressMode = I2C_DUALADDRESS_DISABLE;
  hi2c1.Init.OwnAddress2 = 0;
  hi2c1.Init.GeneralCallMode = I2C_GENERALCALL_DISABLE;
  hi2c1.Init.NoStretchMode = I2C_NOSTRETCH_DISABLE;
  if (HAL_I2C_Init(&hi2c1) != HAL_OK)
  {
    Error_Handler();
  }
}

void HAL_I2C_MspInit(I2C_HandleTypeDef *hi2c)
{
  GPIO_InitTypeDef GPIO_InitStruct = {0};
  if (hi2c->Instance == I2C1)
  {
    __HAL_RCC_GPIOB_CLK_ENABLE();
    /* PB8 = D15 = I2C1_SCL, PB9 = D14 = I2C1_SDA (open drain; the
       modules provide the pull-ups) */
    GPIO_InitStruct.Pin = GPIO_PIN_8 | GPIO_PIN_9;
    GPIO_InitStruct.Mode = GPIO_MODE_AF_OD;
    GPIO_InitStruct.Pull = GPIO_NOPULL;
    GPIO_InitStruct.Speed = GPIO_SPEED_FREQ_VERY_HIGH;
    GPIO_InitStruct.Alternate = GPIO_AF4_I2C1;
    HAL_GPIO_Init(GPIOB, &GPIO_InitStruct);
    __HAL_RCC_I2C1_CLK_ENABLE();

    hdma_i2c1_tx.Instance = DMA1_Stream6;
    hdma_i2c1_tx.Init.Channel = DMA_CHANNEL_1;
    hdma_i2c1_tx.Init.Direction = DMA_MEMORY_TO_PERIPH;
    hdma_i2c1_tx.Init.PeriphInc = DMA_PINC_DISABLE;
    hdma_i2c1_tx.Init.MemInc = DMA_MINC_ENABLE;
    hdma_i2c1_tx.Init.PeriphDataAlignment = DMA_PDATAALIGN_BYTE;
    hdma_i2c1_tx.Init.MemDataAlignment = DMA_MDATAALIGN_BYTE;
    hdma_i2c1_tx.Init.Mode = DMA_NORMAL;
    hdma_i2c1_tx.Init.Priority = DMA_PRIORITY_LOW;
    hdma_i2c1_tx.Init.FIFOMode = DMA_FIFOMODE_DISABLE;
    check(HAL_DMA_Init(&hdma_i2c1_tx));
    __HAL_LINKDMA(hi2c, hdmatx, hdma_i2c1_tx);

    hdma_i2c1_rx.Instance = DMA1_Stream0;
    hdma_i2c1_rx.Init = hdma_i2c1_tx.Init;
    hdma_i2c1_rx.Init.Direction = DMA_PERIPH_TO_MEMORY;
    check(HAL_DMA_Init(&hdma_i2c1_rx));
    __HAL_LINKDMA(hi2c, hdmarx, hdma_i2c1_rx);

    HAL_NVIC_SetPriority(I2C1_EV_IRQn, 0, 0);
    HAL_NVIC_EnableIRQ(I2C1_EV_IRQn);
    HAL_NVIC_SetPriority(I2C1_ER_IRQn, 0, 0);
    HAL_NVIC_EnableIRQ(I2C1_ER_IRQn);
  }
}

static void MX_GPIO_Init(void)
{
  GPIO_InitTypeDef GPIO_InitStruct = {0};
  __HAL_RCC_GPIOC_CLK_ENABLE();
  GPIO_InitStruct.Pin = B1_Pin;
  GPIO_InitStruct.Mode = GPIO_MODE_INPUT;
  GPIO_InitStruct.Pull = GPIO_NOPULL;
  HAL_GPIO_Init(B1_GPIO_Port, &GPIO_InitStruct);
}

static void MX_DMA_Init(void)
{
  __HAL_RCC_DMA1_CLK_ENABLE();
  HAL_NVIC_SetPriority(DMA1_Stream0_IRQn, 0, 0);
  HAL_NVIC_EnableIRQ(DMA1_Stream0_IRQn);
  HAL_NVIC_SetPriority(DMA1_Stream6_IRQn, 0, 0);
  HAL_NVIC_EnableIRQ(DMA1_Stream6_IRQn);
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
