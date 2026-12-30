/*
 * CubeMX-style HAL example: a melody over I2S to an amplifier.
 *
 *   I2S3 (master, transmit)   48 kHz, 16 bits, Philips format
 *     PB3 (D3) CK -> BCLK, PA4 (A2) WS -> LRC, PB5 (D4) SD -> DIN
 *     MAX98357A amplifier with a speaker, VIN on 5V
 *   DMA1 Stream5 (SPI3_TX, circular) keeps feeding the two halves of a
 *   buffer: while one half goes out, the program computes the other.
 *
 *   B1 (PC13)  starts and stops the melody
 *
 * A buzzer knows on and off; I2S carries the wave itself. Each note here is
 * a sine from a table with an overtone, and it fades out like a plucked
 * string.
 */
#include <math.h>
#include <stdio.h>
#include "main.h"

UART_HandleTypeDef huart2;
I2S_HandleTypeDef hi2s3;
DMA_HandleTypeDef hdma_spi3_tx;

#define RATE 48000
#define FRAMES 480 /* per half: 10 ms */
#define TABLE 256

typedef struct {
  uint16_t hz;
  uint16_t ms;
} Note;

/* "Twinkle, twinkle, little star" */
static const Note melody[] = {
    {523, 400}, {523, 400}, {784, 400}, {784, 400}, {880, 400}, {880, 400}, {784, 800},
    {698, 400}, {698, 400}, {659, 400}, {659, 400}, {587, 400}, {587, 400}, {523, 800},
};
#define NOTES (sizeof melody / sizeof melody[0])

static int16_t table[TABLE];
static int16_t buffer[2 * FRAMES * 2]; /* two halves of left and right */
static volatile int half_free = -1;
static volatile uint32_t late;

static uint32_t phase, step, left, note;
static float level;
static volatile int playing = 1;

static void MX_GPIO_Init(void);
static void MX_DMA_Init(void);
static void MX_USART2_UART_Init(void);
static void MX_I2S3_Init(void);

int __io_putchar(int ch) {
  uint8_t c = (uint8_t)ch;
  HAL_UART_Transmit(&huart2, &c, 1, HAL_MAX_DELAY);
  return ch;
}

static void start_note(uint32_t n) {
  note = n % NOTES;
  /* The phase is 32 bits for one turn. */
  step = (uint32_t)(((uint64_t)melody[note].hz << 32) / RATE);
  left = (uint32_t)melody[note].ms * (RATE / 1000);
  level = 0.6f;
}

static void fill(int16_t *out) {
  for (int i = 0; i < FRAMES; i++) {
    int16_t s = 0;
    if (playing) {
      if (left == 0) start_note(note + 1);
      left--;
      phase += step;
      s = (int16_t)(level * (float)table[phase >> 24]);
      level *= 0.99994f; /* fades out within half a second */
    }
    *out++ = s; /* left */
    *out++ = s; /* right */
  }
}

int main(void) {
  HAL_Init();
  SystemClock_Config();
  MX_GPIO_Init();
  MX_DMA_Init();
  MX_USART2_UART_Init();
  MX_I2S3_Init();

  for (int i = 0; i < TABLE; i++) {
    float turn = 2.0f * 3.14159265f * (float)i / TABLE;
    table[i] = (int16_t)(32767.0f * (0.8f * sinf(turn) + 0.2f * sinf(2.0f * turn)));
  }
  start_note(0);
  fill(buffer);
  fill(buffer + 2 * FRAMES);
  printf("I2S: %u Hz, 16 bits\r\n", RATE);
  /* The length is in half words: 2 halves of FRAMES left and right. */
  HAL_I2S_Transmit_DMA(&hi2s3, (uint16_t *)buffer, 2 * FRAMES * 2);

  uint32_t shown = NOTES;
  while (1) {
    if (half_free >= 0) {
      int half = half_free;
      half_free = -1;
      fill(buffer + half * 2 * FRAMES);
    }
    if (playing && note != shown) {
      shown = note;
      printf("note %u: %u Hz (late: %lu)\r\n", (unsigned)note + 1, melody[note].hz, late);
    }
  }
}

void HAL_I2S_TxHalfCpltCallback(I2S_HandleTypeDef *hi2s) {
  if (hi2s->Instance != SPI3) return;
  if (half_free >= 0) late++;
  half_free = 0;
}

void HAL_I2S_TxCpltCallback(I2S_HandleTypeDef *hi2s) {
  if (hi2s->Instance != SPI3) return;
  if (half_free >= 0) late++;
  half_free = 1;
}

void HAL_GPIO_EXTI_Callback(uint16_t pin) {
  static uint32_t last;
  if (pin == B1_Pin && HAL_GetTick() - last > 200) {
    last = HAL_GetTick();
    playing = !playing;
  }
}

/* I2S3 init function (as CubeMX generates it) */
static void MX_I2S3_Init(void) {
  hi2s3.Instance = SPI3;
  hi2s3.Init.Mode = I2S_MODE_MASTER_TX;
  hi2s3.Init.Standard = I2S_STANDARD_PHILIPS;
  hi2s3.Init.DataFormat = I2S_DATAFORMAT_16B;
  hi2s3.Init.MCLKOutput = I2S_MCLKOUTPUT_DISABLE;
  hi2s3.Init.AudioFreq = I2S_AUDIOFREQ_48K;
  hi2s3.Init.CPOL = I2S_CPOL_LOW;
  hi2s3.Init.ClockSource = I2S_CLOCK_PLL;
  hi2s3.Init.FullDuplexMode = I2S_FULLDUPLEXMODE_DISABLE;
  if (HAL_I2S_Init(&hi2s3) != HAL_OK) Error_Handler();
}

void HAL_I2S_MspInit(I2S_HandleTypeDef *hi2s) {
  GPIO_InitTypeDef GPIO_InitStruct = {0};
  RCC_PeriphCLKInitTypeDef PeriphClkInitStruct = {0};
  if (hi2s->Instance != SPI3) return;

  /* PLLI2S: 1 MHz * 192 / 5 = 38.4 MHz = 25 * 32 * 48 kHz exactly */
  PeriphClkInitStruct.PeriphClockSelection = RCC_PERIPHCLK_I2S;
  PeriphClkInitStruct.PLLI2S.PLLI2SN = 192;
  PeriphClkInitStruct.PLLI2S.PLLI2SR = 5;
  if (HAL_RCCEx_PeriphCLKConfig(&PeriphClkInitStruct) != HAL_OK) Error_Handler();

  __HAL_RCC_SPI3_CLK_ENABLE();
  __HAL_RCC_GPIOA_CLK_ENABLE();
  __HAL_RCC_GPIOB_CLK_ENABLE();
  GPIO_InitStruct.Pin = GPIO_PIN_4;
  GPIO_InitStruct.Mode = GPIO_MODE_AF_PP;
  GPIO_InitStruct.Pull = GPIO_NOPULL;
  GPIO_InitStruct.Speed = GPIO_SPEED_FREQ_LOW;
  GPIO_InitStruct.Alternate = GPIO_AF6_SPI3;
  HAL_GPIO_Init(GPIOA, &GPIO_InitStruct);
  GPIO_InitStruct.Pin = GPIO_PIN_3 | GPIO_PIN_5;
  HAL_GPIO_Init(GPIOB, &GPIO_InitStruct);

  hdma_spi3_tx.Instance = DMA1_Stream5;
  hdma_spi3_tx.Init.Channel = DMA_CHANNEL_0;
  hdma_spi3_tx.Init.Direction = DMA_MEMORY_TO_PERIPH;
  hdma_spi3_tx.Init.PeriphInc = DMA_PINC_DISABLE;
  hdma_spi3_tx.Init.MemInc = DMA_MINC_ENABLE;
  hdma_spi3_tx.Init.PeriphDataAlignment = DMA_PDATAALIGN_HALFWORD;
  hdma_spi3_tx.Init.MemDataAlignment = DMA_MDATAALIGN_HALFWORD;
  hdma_spi3_tx.Init.Mode = DMA_CIRCULAR;
  hdma_spi3_tx.Init.Priority = DMA_PRIORITY_HIGH;
  hdma_spi3_tx.Init.FIFOMode = DMA_FIFOMODE_DISABLE;
  if (HAL_DMA_Init(&hdma_spi3_tx) != HAL_OK) Error_Handler();
  __HAL_LINKDMA(hi2s, hdmatx, hdma_spi3_tx);
}

static void MX_DMA_Init(void) {
  __HAL_RCC_DMA1_CLK_ENABLE();
  HAL_NVIC_SetPriority(DMA1_Stream5_IRQn, 1, 0);
  HAL_NVIC_EnableIRQ(DMA1_Stream5_IRQn);
}

void DMA1_Stream5_IRQHandler(void) { HAL_DMA_IRQHandler(&hdma_spi3_tx); }
void EXTI15_10_IRQHandler(void) { HAL_GPIO_EXTI_IRQHandler(B1_Pin); }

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
  __HAL_RCC_GPIOC_CLK_ENABLE();
  GPIO_InitStruct.Pin = B1_Pin;
  GPIO_InitStruct.Mode = GPIO_MODE_IT_FALLING;
  GPIO_InitStruct.Pull = GPIO_NOPULL;
  HAL_GPIO_Init(B1_GPIO_Port, &GPIO_InitStruct);
  HAL_NVIC_SetPriority(EXTI15_10_IRQn, 2, 0);
  HAL_NVIC_EnableIRQ(EXTI15_10_IRQn);
}
