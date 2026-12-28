/*
 * CubeMX-style HAL example: a BME280 (temperature, humidity, pressure) on
 * SPI1 in normal mode, with its IIR filter switched on and off by B1.
 *
 *   D13 (PA5, SPI1_SCK)   SCL (SCK)
 *   D11 (PA7, SPI1_MOSI)  SDA (SDI)
 *   D12 (PA6, SPI1_MISO)  SDO
 *   D10 (PB6, GPIO)       CSB, low during a frame
 *   3V3, GND              VCC and GND
 *   B1 (PC13)             filter off / coefficient 16
 *
 * CSB low selects SPI until the sensor loses its supply. A frame starts
 * with the register address: its top bit is 1 to read (the registers' own
 * top bit is always 1) and 0 to write. A read goes on register after
 * register, a write takes address and value in turn.
 *
 * In normal mode the sensor measures by itself: a conversion, the standby
 * time, the next conversion. The filter takes only 1/16 of every change
 * into the result: move the pressure slider and see the two settings. The
 * order matters: ctrl_hum (0xF2) works only once ctrl_meas (0xF4) is
 * written after it, and config (0xF5) is to be written in sleep mode.
 */
#include <stdio.h>
#include <stdlib.h>
#include "main.h"

#define CS_PORT GPIOB
#define CS_PIN GPIO_PIN_6

UART_HandleTypeDef huart2;
SPI_HandleTypeDef hspi1;

static void MX_GPIO_Init(void);
static void MX_SPI1_Init(void);
static void MX_USART2_UART_Init(void);

/* ---------------------------------------------------------- BME280 */

static uint16_t dig_T1, dig_P1;
static int16_t dig_T2, dig_T3, dig_P[10]; /* dig_P[2] … dig_P[9] */
static uint8_t dig_H1, dig_H3;
static int16_t dig_H2, dig_H4, dig_H5;
static int8_t dig_H6;
static int32_t t_fine;

static void bme_read(uint8_t reg, uint8_t *buf, uint16_t n)
{
  uint8_t addr = reg | 0x80; /* top bit 1: read */
  HAL_GPIO_WritePin(CS_PORT, CS_PIN, GPIO_PIN_RESET);
  HAL_SPI_Transmit(&hspi1, &addr, 1, 10);
  HAL_SPI_Receive(&hspi1, buf, n, 10);
  HAL_GPIO_WritePin(CS_PORT, CS_PIN, GPIO_PIN_SET);
}

static void bme_write(uint8_t reg, uint8_t v)
{
  uint8_t frame[2] = {reg & 0x7F, v}; /* top bit 0: write */
  HAL_GPIO_WritePin(CS_PORT, CS_PIN, GPIO_PIN_RESET);
  HAL_SPI_Transmit(&hspi1, frame, 2, 10);
  HAL_GPIO_WritePin(CS_PORT, CS_PIN, GPIO_PIN_SET);
}

/* Temperature in 0.01 °C (datasheet: BME280_compensate_T_int32). */
static int32_t compensate_T(int32_t adc_T)
{
  int32_t var1 = ((((adc_T >> 3) - ((int32_t)dig_T1 << 1))) * ((int32_t)dig_T2)) >> 11;
  int32_t var2 = (((((adc_T >> 4) - ((int32_t)dig_T1)) * ((adc_T >> 4) - ((int32_t)dig_T1))) >> 12) *
                  ((int32_t)dig_T3)) >> 14;
  t_fine = var1 + var2;
  return (t_fine * 5 + 128) >> 8;
}

/* Pressure in Pa as Q24.8 (datasheet: BME280_compensate_P_int64). */
static uint32_t compensate_P(int32_t adc_P)
{
  int64_t var1 = ((int64_t)t_fine) - 128000;
  int64_t var2 = var1 * var1 * (int64_t)dig_P[6];
  var2 = var2 + ((var1 * (int64_t)dig_P[5]) << 17);
  var2 = var2 + (((int64_t)dig_P[4]) << 35);
  var1 = ((var1 * var1 * (int64_t)dig_P[3]) >> 8) + ((var1 * (int64_t)dig_P[2]) << 12);
  var1 = (((((int64_t)1) << 47) + var1)) * ((int64_t)dig_P1) >> 33;
  if (var1 == 0)
  {
    return 0; /* avoid a division by zero */
  }
  int64_t p = 1048576 - adc_P;
  p = (((p << 31) - var2) * 3125) / var1;
  var1 = (((int64_t)dig_P[9]) * (p >> 13) * (p >> 13)) >> 25;
  var2 = (((int64_t)dig_P[8]) * p) >> 19;
  p = ((p + var1 + var2) >> 8) + (((int64_t)dig_P[7]) << 4);
  return (uint32_t)p;
}

/* Humidity in %RH as Q22.10 (datasheet: bme280_compensate_H_int32). */
static uint32_t compensate_H(int32_t adc_H)
{
  int32_t v = t_fine - 76800;
  v = (((((adc_H << 14) - (((int32_t)dig_H4) << 20) - (((int32_t)dig_H5) * v)) + 16384) >> 15) *
       (((((((v * ((int32_t)dig_H6)) >> 10) * (((v * ((int32_t)dig_H3)) >> 11) + 32768)) >> 10) + 2097152) *
             ((int32_t)dig_H2) + 8192) >> 14));
  v = v - (((((v >> 15) * (v >> 15)) >> 7) * ((int32_t)dig_H1)) >> 4);
  v = v < 0 ? 0 : v;
  v = v > 419430400 ? 419430400 : v;
  return (uint32_t)(v >> 12);
}

static void bme_calibration(void)
{
  uint8_t c[24], h[7];
  bme_read(0x88, c, sizeof c);
  dig_T1 = (uint16_t)(c[1] << 8 | c[0]);
  dig_T2 = (int16_t)(c[3] << 8 | c[2]);
  dig_T3 = (int16_t)(c[5] << 8 | c[4]);
  dig_P1 = (uint16_t)(c[7] << 8 | c[6]);
  for (int i = 2; i <= 9; i++)
  {
    dig_P[i] = (int16_t)(c[5 + 2 * i] << 8 | c[4 + 2 * i]);
  }
  bme_read(0xA1, &dig_H1, 1);
  bme_read(0xE1, h, sizeof h);
  dig_H2 = (int16_t)(h[1] << 8 | h[0]);
  dig_H3 = h[2];
  /* H4 and H5 are 12 bits each and share 0xE5. */
  dig_H4 = (int16_t)((int8_t)h[3] * 16 | (h[4] & 0x0F));
  dig_H5 = (int16_t)((int8_t)h[5] * 16 | h[4] >> 4);
  dig_H6 = (int8_t)h[6];
}

/* Normal mode, a measurement about every 100 ms. */
static void bme_start(int filter_on)
{
  bme_write(0xF4, 0x00);                              /* sleep: config may be written */
  bme_write(0xF5, 0x20 | (filter_on ? 0x04 << 2 : 0)); /* standby 62.5 ms, IIR filter 16 or off */
  bme_write(0xF2, 0x01);                              /* humidity x1 … */
  bme_write(0xF4, 0x20 | 0x10 | 0x03);                /* … with this write; T x1, P x8, normal */
}

int main(void)
{
  HAL_Init();
  SystemClock_Config();
  MX_GPIO_Init();
  MX_SPI1_Init();
  MX_USART2_UART_Init();
  printf("BME280 on SPI1 (D13 SCK, D11 SDI, D12 SDO, D10 CSB)\r\n");

  uint8_t id = 0;
  while (bme_read(0xD0, &id, 1), id != 0x60)
  {
    printf("chip id 0x%02X: no BME280 (0x58 is a BMP280, without humidity)\r\n", id);
    HAL_Delay(1000);
  }
  printf("chip id 0x60 (BME280)\r\n");
  bme_write(0xE0, 0xB6); /* soft reset */
  HAL_Delay(5);
  bme_calibration();
  int filter_on = 0;
  bme_start(filter_on);

  int was_pressed = 0;
  uint32_t next = HAL_GetTick() + 200;
  while (1)
  {
    int pressed = HAL_GPIO_ReadPin(B1_GPIO_Port, B1_Pin) == GPIO_PIN_RESET;
    if (pressed && !was_pressed)
    {
      filter_on = !filter_on;
      bme_start(filter_on);
      printf("filter %s\r\n", filter_on ? "16" : "off");
    }
    was_pressed = pressed;

    if ((int32_t)(HAL_GetTick() - next) >= 0)
    {
      next += 200;
      uint8_t d[8];
      bme_read(0xF7, d, sizeof d); /* in one burst: all of one measurement */
      int32_t adc_P = (int32_t)d[0] << 12 | (int32_t)d[1] << 4 | d[2] >> 4;
      int32_t adc_T = (int32_t)d[3] << 12 | (int32_t)d[4] << 4 | d[5] >> 4;
      int32_t adc_H = (int32_t)d[6] << 8 | d[7];
      int32_t t = compensate_T(adc_T); /* first: the others use t_fine */
      uint32_t p = compensate_P(adc_P) / 256;
      uint32_t h = compensate_H(adc_H) * 10 / 1024;
      printf("T %s%ld.%02ld C  H %lu.%lu %%  P %lu.%02lu hPa\r\n", t < 0 ? "-" : "", labs(t) / 100, labs(t) % 100,
             (unsigned long)(h / 10), (unsigned long)(h % 10), (unsigned long)(p / 100), (unsigned long)(p % 100));
    }
    HAL_Delay(10);
  }
}

/* ------------------------------------------------------- peripherals */

static void MX_GPIO_Init(void)
{
  GPIO_InitTypeDef g = {0};
  __HAL_RCC_GPIOB_CLK_ENABLE();
  __HAL_RCC_GPIOC_CLK_ENABLE();
  HAL_GPIO_WritePin(CS_PORT, CS_PIN, GPIO_PIN_SET); /* not selected */
  g.Pin = CS_PIN;
  g.Mode = GPIO_MODE_OUTPUT_PP;
  g.Pull = GPIO_NOPULL;
  g.Speed = GPIO_SPEED_FREQ_HIGH;
  HAL_GPIO_Init(CS_PORT, &g);
  g.Pin = B1_Pin;
  g.Mode = GPIO_MODE_INPUT;
  HAL_GPIO_Init(B1_GPIO_Port, &g);
}

static void MX_SPI1_Init(void)
{
  hspi1.Instance = SPI1;
  hspi1.Init.Mode = SPI_MODE_MASTER;
  hspi1.Init.Direction = SPI_DIRECTION_2LINES;
  hspi1.Init.DataSize = SPI_DATASIZE_8BIT;
  hspi1.Init.CLKPolarity = SPI_POLARITY_LOW; /* mode 0 (mode 3 works too) */
  hspi1.Init.CLKPhase = SPI_PHASE_1EDGE;
  hspi1.Init.NSS = SPI_NSS_SOFT;
  hspi1.Init.BaudRatePrescaler = SPI_BAUDRATEPRESCALER_16; /* 5.25 MHz (at most 10) */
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
    /* PA5 = SCK, PA6 = MISO, PA7 = MOSI */
    g.Pin = GPIO_PIN_5 | GPIO_PIN_6 | GPIO_PIN_7;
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
