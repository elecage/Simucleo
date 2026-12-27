/*
 * CubeMX-style HAL example: two I2C modules that call the MCU with their
 * interrupt pins, so that it sleeps instead of asking them again and again.
 *
 *   DS3231 SQW — PB3 (D3): low when alarm 1 matches (every 5 seconds)
 *   MPU-6050 INT — PA10 (D2): a pulse for every new sample (50 per second)
 *   both on I2C1: PB8 (D15) = SCL, PB9 (D14) = SDA
 *
 * The two chips have the same address, 0x68, so AD0 of the MPU-6050 is
 * high here (0x69). The motion sensor stores its samples in its FIFO; the
 * MCU counts the pulses and fetches 25 samples in one go.
 */
#include <stdio.h>
#include "main.h"

#define RTC_ADDRESS (0x68 << 1)
#define IMU_ADDRESS (0x69 << 1)
#define SAMPLES     25 /* fetched together: twice a second */

UART_HandleTypeDef huart2;
I2C_HandleTypeDef hi2c1;

static volatile uint8_t alarm;
static volatile uint16_t samples;

static void MX_GPIO_Init(void);
static void MX_I2C1_Init(void);
static void MX_USART2_UART_Init(void);

void HAL_GPIO_EXTI_Callback(uint16_t pin)
{
  if (pin == GPIO_PIN_3)
  {
    alarm = 1;
  }
  else if (pin == GPIO_PIN_10)
  {
    samples++;
  }
}

void EXTI3_IRQHandler(void)
{
  HAL_GPIO_EXTI_IRQHandler(GPIO_PIN_3);
}

void EXTI15_10_IRQHandler(void)
{
  HAL_GPIO_EXTI_IRQHandler(GPIO_PIN_10);
}

static void check(HAL_StatusTypeDef status)
{
  if (status != HAL_OK)
  {
    printf("I2C error 0x%02lX: check the wiring\r\n", (unsigned long)HAL_I2C_GetError(&hi2c1));
    Error_Handler();
  }
}

static void write_reg(uint16_t device, uint8_t reg, uint8_t value)
{
  check(HAL_I2C_Mem_Write(&hi2c1, device, reg, I2C_MEMADD_SIZE_8BIT, &value, 1, 100));
}

static void read_regs(uint16_t device, uint8_t reg, uint8_t *data, uint16_t size)
{
  check(HAL_I2C_Mem_Read(&hi2c1, device, reg, I2C_MEMADD_SIZE_8BIT, data, size, 200));
}

/* ------------------------------------------------------------ DS3231 */

/* Alarm 1 at the next multiple of 5 seconds, whatever the minute, hour and
 * day (their mask bits, bit 7, are set). */
static void set_next_alarm(uint8_t seconds)
{
  uint8_t next = (uint8_t)((seconds / 5 + 1) * 5 % 60);
  uint8_t a1[4] = {(uint8_t)(next / 10 << 4 | next % 10), 0x80, 0x80, 0x80};
  check(HAL_I2C_Mem_Write(&hi2c1, RTC_ADDRESS, 0x07, I2C_MEMADD_SIZE_8BIT, a1, 4, 100));
}

static uint8_t print_time(void)
{
  uint8_t t[3];
  read_regs(RTC_ADDRESS, 0x00, t, 3);
  printf("%02x:%02x:%02x", t[2] & 0x3F, t[1], t[0]); /* BCD: print as hex */
  return (uint8_t)((t[0] >> 4) * 10 + (t[0] & 0x0F));
}

static void rtc_start(void)
{
  printf("started at ");
  set_next_alarm(print_time());
  printf("\r\n");
  write_reg(RTC_ADDRESS, 0x0F, 0x00); /* clear the alarm flags */
  write_reg(RTC_ADDRESS, 0x0E, 0x05); /* INTCN | A1IE: the pin is the alarm */
}

/* ---------------------------------------------------------- MPU-6050 */

static void imu_start(void)
{
  write_reg(IMU_ADDRESS, 0x6B, 0x00); /* wake up */
  write_reg(IMU_ADDRESS, 0x1A, 0x03); /* low-pass filter: 1 kHz inside */
  write_reg(IMU_ADDRESS, 0x19, 19);   /* 1 kHz / (19 + 1) = 50 Hz */
  write_reg(IMU_ADDRESS, 0x23, 0x08); /* the accelerometer goes into the FIFO */
  write_reg(IMU_ADDRESS, 0x6A, 0x04); /* empty the FIFO … */
  write_reg(IMU_ADDRESS, 0x6A, 0x40); /* … and switch it on */
  write_reg(IMU_ADDRESS, 0x38, 0x01); /* INT for every new sample */
}

static void imu_fetch(void)
{
  static uint8_t fifo[SAMPLES * 6];
  uint8_t count[2];
  read_regs(IMU_ADDRESS, 0x72, count, 2);
  uint16_t bytes = (uint16_t)(count[0] << 8 | count[1]);
  uint16_t n = bytes / 6 < SAMPLES ? bytes / 6 : SAMPLES;
  if (n == 0)
  {
    return;
  }
  read_regs(IMU_ADDRESS, 0x74, fifo, n * 6);

  int32_t sum[3] = {0}, low = INT16_MAX, high = INT16_MIN;
  for (uint16_t i = 0; i < n; i++)
  {
    for (int axis = 0; axis < 3; axis++)
    {
      int16_t v = (int16_t)(fifo[i * 6 + axis * 2] << 8 | fifo[i * 6 + axis * 2 + 1]);
      sum[axis] += v;
      if (axis == 0)
      {
        low = v < low ? v : low;
        high = v > high ? v : high;
      }
    }
  }
  /* 16384 = 1 g; printed in mg */
  printf("%2u samples: x %5ld y %5ld z %5ld mg%s\r\n", n, (long)(sum[0] / n * 1000 / 16384),
         (long)(sum[1] / n * 1000 / 16384), (long)(sum[2] / n * 1000 / 16384),
         high - low > 4096 ? "  <- shaken" : "");
}

/* -------------------------------------------------------------- main */

int main(void)
{
  HAL_Init();
  SystemClock_Config();
  MX_GPIO_Init();
  MX_USART2_UART_Init();
  MX_I2C1_Init();

  rtc_start();
  imu_start();

  while (1)
  {
    if (alarm)
    {
      alarm = 0;
      HAL_GPIO_TogglePin(GPIOA, GPIO_PIN_5);
      printf("alarm at ");
      set_next_alarm(print_time());
      printf("\r\n");
      write_reg(RTC_ADDRESS, 0x0F, 0x00); /* SQW goes high again */
    }
    if (samples >= SAMPLES)
    {
      samples -= SAMPLES;
      imu_fetch();
    }
    HAL_PWR_EnterSLEEPMode(PWR_MAINREGULATOR_ON, PWR_SLEEPENTRY_WFI);
  }
}

static void MX_GPIO_Init(void)
{
  GPIO_InitTypeDef g = {0};
  __HAL_RCC_GPIOA_CLK_ENABLE();
  __HAL_RCC_GPIOB_CLK_ENABLE();
  g.Pin = GPIO_PIN_5; /* PA5: LD2 */
  g.Mode = GPIO_MODE_OUTPUT_PP;
  HAL_GPIO_Init(GPIOA, &g);
  g.Pin = GPIO_PIN_10; /* PA10 = D2: INT, active high */
  g.Mode = GPIO_MODE_IT_RISING;
  g.Pull = GPIO_NOPULL;
  HAL_GPIO_Init(GPIOA, &g);
  g.Pin = GPIO_PIN_3; /* PB3 = D3: SQW, open drain, active low */
  g.Mode = GPIO_MODE_IT_FALLING;
  g.Pull = GPIO_PULLUP;
  HAL_GPIO_Init(GPIOB, &g);
  HAL_NVIC_SetPriority(EXTI3_IRQn, 5, 0);
  HAL_NVIC_EnableIRQ(EXTI3_IRQn);
  HAL_NVIC_SetPriority(EXTI15_10_IRQn, 5, 0);
  HAL_NVIC_EnableIRQ(EXTI15_10_IRQn);
}

static void MX_I2C1_Init(void)
{
  hi2c1.Instance = I2C1;
  hi2c1.Init.ClockSpeed = 400000;
  hi2c1.Init.DutyCycle = I2C_DUTYCYCLE_2;
  hi2c1.Init.OwnAddress1 = 0;
  hi2c1.Init.AddressingMode = I2C_ADDRESSINGMODE_7BIT;
  hi2c1.Init.DualAddressMode = I2C_DUALADDRESS_DISABLE;
  hi2c1.Init.GeneralCallMode = I2C_GENERALCALL_DISABLE;
  hi2c1.Init.NoStretchMode = I2C_NOSTRETCH_DISABLE;
  if (HAL_I2C_Init(&hi2c1) != HAL_OK)
  {
    Error_Handler();
  }
}

void HAL_I2C_MspInit(I2C_HandleTypeDef *hi2c)
{
  GPIO_InitTypeDef g = {0};
  if (hi2c->Instance == I2C1)
  {
    __HAL_RCC_GPIOB_CLK_ENABLE();
    g.Pin = GPIO_PIN_8 | GPIO_PIN_9; /* PB8 = SCL, PB9 = SDA */
    g.Mode = GPIO_MODE_AF_OD;
    g.Pull = GPIO_NOPULL; /* the modules have pull-ups */
    g.Speed = GPIO_SPEED_FREQ_VERY_HIGH;
    g.Alternate = GPIO_AF4_I2C1;
    HAL_GPIO_Init(GPIOB, &g);
    __HAL_RCC_I2C1_CLK_ENABLE();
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
