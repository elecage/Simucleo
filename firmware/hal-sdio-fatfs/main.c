/*
 * CubeMX-style HAL example: an SD card on the 4-bit SD bus (SDIO).
 *
 *   SDIO (24 MHz, 4 bits)  PC12 CLK, PD2 CMD, PC8-PC11 D0-D3
 *     The clock is the PLL's Q output, 48 MHz, divided by 2.
 *   DMA2 stream 3 / 6      SDIO receive / transmit, channel 4; the SDIO says
 *                          when a transfer ends (peripheral flow control)
 *
 *   B1 (PC13)  measure again
 *
 * Prints what the card says about itself, formats a blank one, writes a
 * file of 128 KiB and reads it back, and prints how fast that went. The
 * SPI example (hal-spi-sd-logger) reaches about a tenth of it.
 */
#include <stdio.h>
#include <string.h>
#include "main.h"
#include "ff.h"
#include "diskio.h"

UART_HandleTypeDef huart2;
SD_HandleTypeDef hsd;
DMA_HandleTypeDef hdma_sdio_rx;
DMA_HandleTypeDef hdma_sdio_tx;

#define FILE_SIZE (128u * 1024u)

static FATFS fs;
static uint32_t buf[1024]; /* 4 KiB, word aligned for the DMA */
static volatile int done;

static void MX_GPIO_Init(void);
static void MX_DMA_Init(void);
static void MX_USART2_UART_Init(void);
static HAL_StatusTypeDef MX_SDIO_SD_Init(void);

/* ------------------------------------------------- FatFs disk driver */

void HAL_SD_RxCpltCallback(SD_HandleTypeDef *h) { done = 1; }
void HAL_SD_TxCpltCallback(SD_HandleTypeDef *h) { done = 1; }
void HAL_SD_ErrorCallback(SD_HandleTypeDef *h) { done = -1; }

/* Wait for the DMA, then for the card to finish programming. */
static DRESULT finish(HAL_StatusTypeDef started)
{
  uint32_t from = HAL_GetTick();
  while (started == HAL_OK && done == 0 && HAL_GetTick() - from < 500)
  {
  }
  if (started != HAL_OK || done != 1)
  {
    return RES_ERROR;
  }
  while (HAL_SD_GetCardState(&hsd) != HAL_SD_CARD_TRANSFER)
  {
    if (HAL_GetTick() - from >= 500)
    {
      return RES_ERROR;
    }
  }
  return RES_OK;
}

DSTATUS disk_initialize(BYTE pdrv) { return HAL_SD_GetState(&hsd) == HAL_SD_STATE_READY ? 0 : STA_NOINIT; }
DSTATUS disk_status(BYTE pdrv) { return disk_initialize(pdrv); }

DRESULT disk_read(BYTE pdrv, BYTE *data, LBA_t sector, UINT count)
{
  if (((uintptr_t)data & 3) == 0)
  {
    done = 0;
    return finish(HAL_SD_ReadBlocks_DMA(&hsd, data, sector, count));
  }
  /* The DMA moves words: a buffer that is not aligned takes a detour. */
  static uint32_t one[128];
  for (; count; count--, sector++, data += 512)
  {
    done = 0;
    if (finish(HAL_SD_ReadBlocks_DMA(&hsd, (uint8_t *)one, sector, 1)) != RES_OK)
    {
      return RES_ERROR;
    }
    memcpy(data, one, 512);
  }
  return RES_OK;
}

DRESULT disk_write(BYTE pdrv, const BYTE *data, LBA_t sector, UINT count)
{
  if (((uintptr_t)data & 3) == 0)
  {
    done = 0;
    return finish(HAL_SD_WriteBlocks_DMA(&hsd, (uint8_t *)data, sector, count));
  }
  static uint32_t one[128];
  for (; count; count--, sector++, data += 512)
  {
    memcpy(one, data, 512);
    done = 0;
    if (finish(HAL_SD_WriteBlocks_DMA(&hsd, (uint8_t *)one, sector, 1)) != RES_OK)
    {
      return RES_ERROR;
    }
  }
  return RES_OK;
}

DRESULT disk_ioctl(BYTE pdrv, BYTE cmd, void *data)
{
  HAL_SD_CardInfoTypeDef info;
  switch (cmd)
  {
  case CTRL_SYNC:
    return RES_OK; /* every write waits for the card */
  case GET_SECTOR_COUNT:
    HAL_SD_GetCardInfo(&hsd, &info);
    *(LBA_t *)data = info.LogBlockNbr;
    return RES_OK;
  case GET_BLOCK_SIZE:
    *(DWORD *)data = 1;
    return RES_OK;
  default:
    return RES_PARERR;
  }
}

DWORD get_fattime(void) { return (DWORD)(2026 - 1980) << 25 | 1 << 21 | 1 << 16; }

/* ----------------------------------------------------------- the test */

static void card_info(void)
{
  HAL_SD_CardInfoTypeDef info;
  HAL_SD_CardCIDTypeDef cid;
  HAL_SD_GetCardInfo(&hsd, &info);
  HAL_SD_GetCardCID(&hsd, &cid);
  printf("card: %s, %lu MiB, maker 0x%02X, name %.4s, RCA 0x%04lX\r\n",
         info.CardType == CARD_SDHC_SDXC ? "SDHC" : "SDSC", (unsigned long)(info.LogBlockNbr / 2048),
         cid.ManufacturerID, (char[]){cid.ProdName1 >> 24, cid.ProdName1 >> 16, cid.ProdName1 >> 8, cid.ProdName1},
         (unsigned long)info.RelCardAdd);
}

static int mount(void)
{
  static BYTE work[FF_MAX_SS];
  FRESULT r = f_mount(&fs, "", 1);
  if (r == FR_NO_FILESYSTEM)
  {
    MKFS_PARM opt = {FM_FAT, 0, 0, 0, 0};
    printf("blank card: formatting... ");
    r = f_mkfs("", &opt, work, sizeof work);
    printf("%s\r\n", r == FR_OK ? "done" : "failed");
    if (r == FR_OK)
    {
      r = f_mount(&fs, "", 1);
    }
  }
  if (r != FR_OK)
  {
    printf("mount failed (FRESULT %d, SD error 0x%lX)\r\n", r, (unsigned long)hsd.ErrorCode);
  }
  return r == FR_OK;
}

static void report(const char *what, uint32_t cycles)
{
  uint32_t us = cycles / (SystemCoreClock / 1000000);
  uint32_t kbs = (uint32_t)((uint64_t)FILE_SIZE * 1000000 / 1024 / us);
  printf("%s %lu KiB: %lu.%lu ms, %lu KiB/s\r\n", what, (unsigned long)(FILE_SIZE / 1024), (unsigned long)(us / 1000),
         (unsigned long)(us / 100 % 10), (unsigned long)kbs);
}

static void speed(uint32_t seed)
{
  FIL f;
  UINT n;
  uint32_t word = seed, wrong = 0, cycles = 0;

  HAL_GPIO_WritePin(LD2_GPIO_Port, LD2_Pin, GPIO_PIN_SET);
  if (f_open(&f, "SPEED.BIN", FA_CREATE_ALWAYS | FA_WRITE) != FR_OK)
  {
    printf("cannot open SPEED.BIN\r\n");
    return;
  }
  for (uint32_t at = 0; at < FILE_SIZE; at += sizeof buf)
  {
    for (int i = 0; i < 1024; i++)
    {
      buf[i] = word += 0x9E3779B9;
    }
    uint32_t from = DWT->CYCCNT;
    if (f_write(&f, buf, sizeof buf, &n) != FR_OK || n != sizeof buf)
    {
      printf("write failed\r\n");
      return;
    }
    cycles += DWT->CYCCNT - from;
  }
  f_close(&f);
  report("write", cycles);

  word = seed;
  cycles = 0;
  f_open(&f, "SPEED.BIN", FA_READ);
  for (uint32_t at = 0; at < FILE_SIZE; at += sizeof buf)
  {
    uint32_t from = DWT->CYCCNT;
    if (f_read(&f, buf, sizeof buf, &n) != FR_OK || n != sizeof buf)
    {
      printf("read failed\r\n");
      return;
    }
    cycles += DWT->CYCCNT - from;
    for (int i = 0; i < 1024; i++)
    {
      wrong += buf[i] != (word += 0x9E3779B9);
    }
  }
  f_close(&f);
  report("read ", cycles);
  printf("compared: %lu wrong words\r\n", (unsigned long)wrong);
  HAL_GPIO_WritePin(LD2_GPIO_Port, LD2_Pin, GPIO_PIN_RESET);
}

int main(void)
{
  HAL_Init();
  SystemClock_Config();
  MX_GPIO_Init();
  MX_DMA_Init();
  MX_USART2_UART_Init();
  printf("SDIO: SD card on the 4-bit bus\r\n");
  CoreDebug->DEMCR |= CoreDebug_DEMCR_TRCENA_Msk;
  DWT->CTRL |= DWT_CTRL_CYCCNTENA_Msk;

  /* (HAL_SD_GetState() says READY even when no card answered.) */
  if (MX_SDIO_SD_Init() != HAL_OK)
  {
    printf("no card (SD error 0x%lX): check the wiring\r\n", (unsigned long)hsd.ErrorCode);
    while (1)
    {
      HAL_GPIO_TogglePin(LD2_GPIO_Port, LD2_Pin);
      HAL_Delay(100);
    }
  }
  card_info();
  int ok = mount();
  if (ok)
  {
    speed(1);
  }
  for (uint32_t run = 2;; run++)
  {
    while (HAL_GPIO_ReadPin(B1_GPIO_Port, B1_Pin) == GPIO_PIN_SET)
    {
      HAL_Delay(10);
    }
    if (ok)
    {
      speed(run);
    }
    while (HAL_GPIO_ReadPin(B1_GPIO_Port, B1_Pin) == GPIO_PIN_RESET)
    {
      HAL_Delay(10);
    }
  }
}

/* ------------------------------------------------------- peripherals */

static HAL_StatusTypeDef MX_SDIO_SD_Init(void)
{
  hsd.Instance = SDIO;
  hsd.Init.ClockEdge = SDIO_CLOCK_EDGE_RISING;
  hsd.Init.ClockBypass = SDIO_CLOCK_BYPASS_DISABLE;
  hsd.Init.ClockPowerSave = SDIO_CLOCK_POWER_SAVE_DISABLE;
  /* The card starts with one data line; four are agreed on afterwards. */
  hsd.Init.BusWide = SDIO_BUS_WIDE_1B;
  hsd.Init.HardwareFlowControl = SDIO_HARDWARE_FLOW_CONTROL_DISABLE;
  hsd.Init.ClockDiv = 0; /* 48 MHz / (0 + 2) */
  if (HAL_SD_Init(&hsd) != HAL_OK)
  {
    return HAL_ERROR;
  }
  return HAL_SD_ConfigWideBusOperation(&hsd, SDIO_BUS_WIDE_4B);
}

static void sdio_dma(DMA_HandleTypeDef *hdma, DMA_Stream_TypeDef *stream, uint32_t direction)
{
  hdma->Instance = stream;
  hdma->Init.Channel = DMA_CHANNEL_4;
  hdma->Init.Direction = direction;
  hdma->Init.PeriphInc = DMA_PINC_DISABLE;
  hdma->Init.MemInc = DMA_MINC_ENABLE;
  hdma->Init.PeriphDataAlignment = DMA_PDATAALIGN_WORD;
  hdma->Init.MemDataAlignment = DMA_MDATAALIGN_WORD;
  hdma->Init.Mode = DMA_PFCTRL;
  hdma->Init.Priority = DMA_PRIORITY_VERY_HIGH;
  hdma->Init.FIFOMode = DMA_FIFOMODE_ENABLE;
  hdma->Init.FIFOThreshold = DMA_FIFO_THRESHOLD_FULL;
  hdma->Init.MemBurst = DMA_MBURST_INC4;
  hdma->Init.PeriphBurst = DMA_PBURST_INC4;
  if (HAL_DMA_Init(hdma) != HAL_OK)
  {
    Error_Handler();
  }
}

void HAL_SD_MspInit(SD_HandleTypeDef *h)
{
  GPIO_InitTypeDef GPIO_InitStruct = {0};
  if (h->Instance == SDIO)
  {
    __HAL_RCC_SDIO_CLK_ENABLE();
    __HAL_RCC_GPIOC_CLK_ENABLE();
    __HAL_RCC_GPIOD_CLK_ENABLE();
    /* PC8-PC11 = D0-D3, PC12 = CK */
    GPIO_InitStruct.Pin = GPIO_PIN_8 | GPIO_PIN_9 | GPIO_PIN_10 | GPIO_PIN_11 | GPIO_PIN_12;
    GPIO_InitStruct.Mode = GPIO_MODE_AF_PP;
    GPIO_InitStruct.Pull = GPIO_NOPULL;
    GPIO_InitStruct.Speed = GPIO_SPEED_FREQ_VERY_HIGH;
    GPIO_InitStruct.Alternate = GPIO_AF12_SDIO;
    HAL_GPIO_Init(GPIOC, &GPIO_InitStruct);
    /* PD2 = CMD */
    GPIO_InitStruct.Pin = GPIO_PIN_2;
    HAL_GPIO_Init(GPIOD, &GPIO_InitStruct);

    sdio_dma(&hdma_sdio_rx, DMA2_Stream3, DMA_PERIPH_TO_MEMORY);
    __HAL_LINKDMA(h, hdmarx, hdma_sdio_rx);
    sdio_dma(&hdma_sdio_tx, DMA2_Stream6, DMA_MEMORY_TO_PERIPH);
    __HAL_LINKDMA(h, hdmatx, hdma_sdio_tx);
    HAL_NVIC_SetPriority(SDIO_IRQn, 5, 0);
    HAL_NVIC_EnableIRQ(SDIO_IRQn);
  }
}

static void MX_DMA_Init(void)
{
  __HAL_RCC_DMA2_CLK_ENABLE();
  HAL_NVIC_SetPriority(DMA2_Stream3_IRQn, 6, 0);
  HAL_NVIC_EnableIRQ(DMA2_Stream3_IRQn);
  HAL_NVIC_SetPriority(DMA2_Stream6_IRQn, 6, 0);
  HAL_NVIC_EnableIRQ(DMA2_Stream6_IRQn);
}

void SDIO_IRQHandler(void) { HAL_SD_IRQHandler(&hsd); }
void DMA2_Stream3_IRQHandler(void) { HAL_DMA_IRQHandler(&hdma_sdio_rx); }
void DMA2_Stream6_IRQHandler(void) { HAL_DMA_IRQHandler(&hdma_sdio_tx); }

static void MX_GPIO_Init(void)
{
  GPIO_InitTypeDef GPIO_InitStruct = {0};
  __HAL_RCC_GPIOA_CLK_ENABLE();
  __HAL_RCC_GPIOC_CLK_ENABLE();
  GPIO_InitStruct.Pin = B1_Pin;
  GPIO_InitStruct.Mode = GPIO_MODE_INPUT;
  GPIO_InitStruct.Pull = GPIO_NOPULL;
  HAL_GPIO_Init(B1_GPIO_Port, &GPIO_InitStruct);
  GPIO_InitStruct.Pin = LD2_Pin;
  GPIO_InitStruct.Mode = GPIO_MODE_OUTPUT_PP;
  GPIO_InitStruct.Speed = GPIO_SPEED_FREQ_LOW;
  HAL_GPIO_Init(LD2_GPIO_Port, &GPIO_InitStruct);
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
