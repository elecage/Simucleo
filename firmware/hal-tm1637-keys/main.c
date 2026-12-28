/*
 * CubeMX-style HAL example: the 16 keys and six digits of a TM1637 module,
 * bit-banged on two GPIO pins with DWT delays.
 *
 *   D2 (PA10)  TM1637 CLK  (open drain; the module has 10 kΩ pull-ups)
 *   D3 (PB3)   TM1637 DIO  (open drain, driven by both ends)
 *   3V3, GND   module VCC and GND
 *
 * The chip scans its keys by itself. To read them: START, the command
 * 0x42 with its ACK, then DIO is released and the chip puts out the next
 * bit, LSB first, after every falling CLK edge; it is read while CLK is
 * high. The byte is 0xF7–0xF0 for keys 1–8 (line K1, SG1–SG8), 0xEF–0xE8
 * for keys 9–16 (line K2) and 0xFF for none. Keys 1–9 and 10 (= 0) type a
 * number into the display, 11 deletes the last digit, 12 clears it.
 */
#include <stdio.h>
#include "main.h"

#define CLK_PORT GPIOA
#define CLK_PIN GPIO_PIN_10
#define DIO_PORT GPIOB
#define DIO_PIN GPIO_PIN_3

UART_HandleTypeDef huart2;

static void MX_GPIO_Init(void);
static void MX_USART2_UART_Init(void);

/* Segments a–g of 0–9. */
static const uint8_t DIGITS[10] = {0x3F, 0x06, 0x5B, 0x4F, 0x66, 0x6D, 0x7D, 0x07, 0x7F, 0x6F};

/* ------------------------------------------------------- DWT delay */

static void dwt_init(void)
{
  CoreDebug->DEMCR |= CoreDebug_DEMCR_TRCENA_Msk;
  DWT->CYCCNT = 0;
  DWT->CTRL |= DWT_CTRL_CYCCNTENA_Msk;
}

static void delay_us(uint32_t us)
{
  uint32_t start = DWT->CYCCNT, ticks = us * (SystemCoreClock / 1000000);
  while (DWT->CYCCNT - start < ticks)
  {
  }
}

/* ---------------------------------------------------------- TM1637 */

/* Open drain: "high" releases the line to the pull-up. */
#define CLK(x) HAL_GPIO_WritePin(CLK_PORT, CLK_PIN, (x) ? GPIO_PIN_SET : GPIO_PIN_RESET)
#define DIO(x) HAL_GPIO_WritePin(DIO_PORT, DIO_PIN, (x) ? GPIO_PIN_SET : GPIO_PIN_RESET)
#define HALF 5 /* µs per half clock: 100 kHz */

static int nacks;

static void tm_start(void)
{
  CLK(1);
  DIO(1);
  delay_us(HALF);
  DIO(0); /* DIO falls while CLK is high */
  delay_us(HALF);
}

static void tm_stop(void)
{
  CLK(0);
  delay_us(HALF);
  DIO(0);
  delay_us(HALF);
  CLK(1);
  delay_us(HALF);
  DIO(1); /* DIO rises while CLK is high */
  delay_us(HALF);
}

/* One byte, LSB first; returns 1 if the chip acknowledged. */
static int tm_write(uint8_t b)
{
  for (int i = 0; i < 8; i++)
  {
    CLK(0);
    DIO((b >> i) & 1); /* change DIO only while CLK is low */
    delay_us(HALF);
    CLK(1); /* the chip samples on the rising edge */
    delay_us(HALF);
  }
  CLK(0);
  DIO(1); /* release DIO: the chip pulls it low */
  delay_us(HALF);
  CLK(1);
  int ack = HAL_GPIO_ReadPin(DIO_PORT, DIO_PIN) == GPIO_PIN_RESET;
  delay_us(HALF);
  CLK(0);
  if (!ack)
  {
    nacks++;
  }
  return ack;
}

/* One byte from the chip, LSB first. DIO stays released all along. */
static uint8_t tm_read(void)
{
  uint8_t v = 0;
  DIO(1);
  for (int i = 0; i < 8; i++)
  {
    CLK(0); /* the chip changes DIO after this edge */
    delay_us(HALF);
    CLK(1);
    if (HAL_GPIO_ReadPin(DIO_PORT, DIO_PIN) == GPIO_PIN_SET)
    {
      v |= (uint8_t)(1u << i);
    }
    delay_us(HALF);
  }
  CLK(0); /* the ACK clock */
  delay_us(HALF);
  CLK(1);
  delay_us(HALF);
  CLK(0);
  return v;
}

/* The pressed key, 1–16, or 0. */
static int tm_key(void)
{
  tm_start();
  tm_write(0x42); /* data command: read the keys */
  uint8_t v = tm_read();
  tm_stop();
  return v >= 0xE8 && v <= 0xF7 ? 0xF8 - v : 0;
}

static void tm_show(const uint8_t seg[6])
{
  tm_start();
  tm_write(0x40); /* data command: write, auto-increment */
  tm_stop();
  tm_start();
  tm_write(0xC0); /* address 0 */
  for (int i = 0; i < 6; i++)
  {
    tm_write(seg[i]);
  }
  tm_stop();
  tm_start();
  tm_write(0x8F); /* display on, full brightness */
  tm_stop();
}

/* The digits typed so far, right-aligned. */
static void show_number(const uint8_t *digit, int n)
{
  uint8_t seg[6] = {0};
  for (int i = 0; i < n; i++)
  {
    seg[6 - n + i] = DIGITS[digit[i]];
  }
  if (n == 0)
  {
    seg[5] = 0x40; /* a dash: ready */
  }
  tm_show(seg);
}

int main(void)
{
  HAL_Init();
  SystemClock_Config();
  MX_GPIO_Init();
  MX_USART2_UART_Init();
  dwt_init();
  printf("TM1637 with keys on D2 (CLK) / D3 (DIO)\r\n");

  uint8_t digit[6];
  int n = 0, held = 0;
  show_number(digit, n);
  if (nacks)
  {
    printf("TM1637: no ACK - check CLK/DIO and power\r\n");
  }
  while (1)
  {
    int key = tm_key();
    if (key && key != held)
    {
      if (key <= 10 && n < 6)
      {
        digit[n++] = (uint8_t)(key % 10);
      }
      else if (key == 11 && n > 0)
      {
        n--;
      }
      else if (key == 12)
      {
        n = 0;
      }
      show_number(digit, n);
      printf("key %d  ", key);
      for (int i = 0; i < n; i++)
      {
        putchar('0' + digit[i]);
      }
      printf("\r\n");
    }
    held = key;
    HAL_Delay(20);
  }
}

/* ------------------------------------------------------- peripherals */

static void MX_GPIO_Init(void)
{
  GPIO_InitTypeDef g = {0};
  __HAL_RCC_GPIOA_CLK_ENABLE();
  __HAL_RCC_GPIOB_CLK_ENABLE();
  HAL_GPIO_WritePin(CLK_PORT, CLK_PIN, GPIO_PIN_SET);
  HAL_GPIO_WritePin(DIO_PORT, DIO_PIN, GPIO_PIN_SET);
  g.Mode = GPIO_MODE_OUTPUT_OD;
  g.Pull = GPIO_NOPULL;
  g.Speed = GPIO_SPEED_FREQ_HIGH;
  g.Pin = CLK_PIN;
  HAL_GPIO_Init(CLK_PORT, &g);
  g.Pin = DIO_PIN;
  HAL_GPIO_Init(DIO_PORT, &g);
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
