/*
 * CubeMX-style HAL example: a digital microphone over I2S.
 *
 *   I2S2 (master, receive)   16 kHz, 24 bits in 32, Philips format
 *     PB10 (D6) CK -> SCK, PB9 (D14) WS -> WS, PC3 (CN7-37) SD <- SD
 *     INMP441 microphone, VDD on 3V3, L/R on GND (the left channel)
 *   DMA1 Stream3 (SPI2_RX, circular) fills a buffer in two halves.
 *
 *   LD2 (PA5)  on while it is louder than 75 dB
 *
 * Every quarter of a second the program prints how loud the sound is (dB
 * SPL, from the microphone's sensitivity: -26 dBFS at 94 dB) and its pitch,
 * counted from the zero crossings.
 */
#include <math.h>
#include <stdio.h>
#include "main.h"

UART_HandleTypeDef huart2;
I2S_HandleTypeDef hi2s2;
DMA_HandleTypeDef hdma_spi2_rx;

#define RATE 16000
#define FRAMES 160 /* per half: 10 ms */
#define WINDOW (RATE / 4)
#define LOUD_DB 75

/* A frame is left and right, each of 32 bits in two half words, the upper
 * one first. */
static uint16_t buffer[2 * FRAMES * 4];
static volatile int half_ready = -1;

static void MX_GPIO_Init(void);
static void MX_DMA_Init(void);
static void MX_USART2_UART_Init(void);
static void MX_I2S2_Init(void);

int __io_putchar(int ch) {
  uint8_t c = (uint8_t)ch;
  HAL_UART_Transmit(&huart2, &c, 1, HAL_MAX_DELAY);
  return ch;
}

int main(void) {
  HAL_Init();
  SystemClock_Config();
  MX_GPIO_Init();
  MX_DMA_Init();
  MX_USART2_UART_Init();
  MX_I2S2_Init();

  printf("I2S microphone: %u Hz, 24 bits\r\n", RATE);
  /* The length is in samples of 24 bits: the HAL doubles it. */
  HAL_I2S_Receive_DMA(&hi2s2, buffer, 2 * FRAMES * 2);

  float sum = 0, mean = 0, before = 0;
  int count = 0, rises = 0;
  int first = 0, last = 0;
  while (1) {
    if (half_ready < 0) {
      __WFI();
      continue;
    }
    const uint16_t *p = buffer + half_ready * FRAMES * 4;
    half_ready = -1;
    for (int i = 0; i < FRAMES; i++, p += 4) {
      int32_t left = (int32_t)((uint32_t)p[0] << 16 | p[1]);
      float s = (float)left / 2147483648.0f;
      mean += (s - mean) * 0.005f; /* a microphone has an offset */
      s -= mean;
      sum += s * s;
      if (before < 0 && s >= 0) {
        if (rises++ == 0) first = count;
        last = count;
      }
      before = s;
      count++;
    }
    if (count < WINDOW) continue;

    /* A sine at full scale is 0 dBFS, and 120 dB SPL. */
    int db = (int)lroundf(10.0f * log10f(2.0f * sum / (float)count + 1e-12f) + 120.0f);
    int hz = rises > 1 ? (int)((float)(rises - 1) * RATE / (float)(last - first) + 0.5f) : 0;
    HAL_GPIO_WritePin(LD2_GPIO_Port, LD2_Pin, db > LOUD_DB ? GPIO_PIN_SET : GPIO_PIN_RESET);
    printf("%3d dB %5d Hz ", db, hz);
    for (int i = 30; i < db; i += 5) putchar('#');
    printf("\r\n");
    sum = 0;
    count = rises = 0;
  }
}

void HAL_I2S_RxHalfCpltCallback(I2S_HandleTypeDef *hi2s) {
  if (hi2s->Instance == SPI2) half_ready = 0;
}

void HAL_I2S_RxCpltCallback(I2S_HandleTypeDef *hi2s) {
  if (hi2s->Instance == SPI2) half_ready = 1;
}

/* I2S2 init function (as CubeMX generates it) */
static void MX_I2S2_Init(void) {
  hi2s2.Instance = SPI2;
  hi2s2.Init.Mode = I2S_MODE_MASTER_RX;
  hi2s2.Init.Standard = I2S_STANDARD_PHILIPS;
  hi2s2.Init.DataFormat = I2S_DATAFORMAT_24B;
  hi2s2.Init.MCLKOutput = I2S_MCLKOUTPUT_DISABLE;
  hi2s2.Init.AudioFreq = I2S_AUDIOFREQ_16K;
  hi2s2.Init.CPOL = I2S_CPOL_LOW;
  hi2s2.Init.ClockSource = I2S_CLOCK_PLL;
  hi2s2.Init.FullDuplexMode = I2S_FULLDUPLEXMODE_DISABLE;
  if (HAL_I2S_Init(&hi2s2) != HAL_OK) Error_Handler();
}

void HAL_I2S_MspInit(I2S_HandleTypeDef *hi2s) {
  GPIO_InitTypeDef GPIO_InitStruct = {0};
  RCC_PeriphCLKInitTypeDef PeriphClkInitStruct = {0};
  if (hi2s->Instance != SPI2) return;

  /* PLLI2S: 1 MHz * 256 / 5 = 51.2 MHz = 50 * 64 * 16 kHz exactly */
  PeriphClkInitStruct.PeriphClockSelection = RCC_PERIPHCLK_I2S;
  PeriphClkInitStruct.PLLI2S.PLLI2SN = 256;
  PeriphClkInitStruct.PLLI2S.PLLI2SR = 5;
  if (HAL_RCCEx_PeriphCLKConfig(&PeriphClkInitStruct) != HAL_OK) Error_Handler();

  __HAL_RCC_SPI2_CLK_ENABLE();
  __HAL_RCC_GPIOB_CLK_ENABLE();
  __HAL_RCC_GPIOC_CLK_ENABLE();
  GPIO_InitStruct.Pin = GPIO_PIN_9 | GPIO_PIN_10;
  GPIO_InitStruct.Mode = GPIO_MODE_AF_PP;
  GPIO_InitStruct.Pull = GPIO_NOPULL;
  GPIO_InitStruct.Speed = GPIO_SPEED_FREQ_LOW;
  GPIO_InitStruct.Alternate = GPIO_AF5_SPI2;
  HAL_GPIO_Init(GPIOB, &GPIO_InitStruct);
  GPIO_InitStruct.Pin = GPIO_PIN_3;
  HAL_GPIO_Init(GPIOC, &GPIO_InitStruct);

  hdma_spi2_rx.Instance = DMA1_Stream3;
  hdma_spi2_rx.Init.Channel = DMA_CHANNEL_0;
  hdma_spi2_rx.Init.Direction = DMA_PERIPH_TO_MEMORY;
  hdma_spi2_rx.Init.PeriphInc = DMA_PINC_DISABLE;
  hdma_spi2_rx.Init.MemInc = DMA_MINC_ENABLE;
  hdma_spi2_rx.Init.PeriphDataAlignment = DMA_PDATAALIGN_HALFWORD;
  hdma_spi2_rx.Init.MemDataAlignment = DMA_MDATAALIGN_HALFWORD;
  hdma_spi2_rx.Init.Mode = DMA_CIRCULAR;
  hdma_spi2_rx.Init.Priority = DMA_PRIORITY_HIGH;
  hdma_spi2_rx.Init.FIFOMode = DMA_FIFOMODE_DISABLE;
  if (HAL_DMA_Init(&hdma_spi2_rx) != HAL_OK) Error_Handler();
  __HAL_LINKDMA(hi2s, hdmarx, hdma_spi2_rx);
}

static void MX_DMA_Init(void) {
  __HAL_RCC_DMA1_CLK_ENABLE();
  HAL_NVIC_SetPriority(DMA1_Stream3_IRQn, 1, 0);
  HAL_NVIC_EnableIRQ(DMA1_Stream3_IRQn);
}

void DMA1_Stream3_IRQHandler(void) { HAL_DMA_IRQHandler(&hdma_spi2_rx); }

static void MX_USART2_UART_Init(void) {
  huart2.Instance = USART2;
  huart2.Init.BaudRate = 115200;
  huart2.Init.WordLength = UART_WORDLENGTH_8B;
  huart2.Init.StopBits = UART_STOPBITS_1;
  huart2.Init.Parity = UART_PARITY_NONE;
  huart2.Init.Mode = UART_MODE_TX_RX;
  huart2.Init.HwFlowCtl = UART_HWCONTROL_NONE;
  huart2.Init.OverSampling = UART_OVERSAMPLING_16;
  if (HAL_UART_Init(&huart2) != HAL_OK) Error_Handler();
}

static void MX_GPIO_Init(void) {
  GPIO_InitTypeDef GPIO_InitStruct = {0};
  __HAL_RCC_GPIOA_CLK_ENABLE();
  HAL_GPIO_WritePin(LD2_GPIO_Port, LD2_Pin, GPIO_PIN_RESET);
  GPIO_InitStruct.Pin = LD2_Pin;
  GPIO_InitStruct.Mode = GPIO_MODE_OUTPUT_PP;
  GPIO_InitStruct.Pull = GPIO_NOPULL;
  GPIO_InitStruct.Speed = GPIO_SPEED_FREQ_LOW;
  HAL_GPIO_Init(LD2_GPIO_Port, &GPIO_InitStruct);
}
