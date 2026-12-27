/*
 * CubeMX-style HAL example: an I2C device made of this board. I2C3 is a
 * slave at address 0x42 with eight registers, like a sensor chip; I2C1 is
 * the master that reads and writes them. Two jumper wires join them, and
 * each line has a 4.7 kΩ pull-up resistor to 3V3.
 *
 *   PB8 (D15, I2C1_SCL) — PA8 (D7, I2C3_SCL)
 *   PB9 (D14, I2C1_SDA) — PC9 (CN10, I2C3_SDA)
 *
 *   register 0  identification (0xA5), read only
 *   register 1  LD2 on (1) or off (0)
 *   register 2  how often the slave was read
 *   registers 3–7  free
 *
 * The slave waits with HAL_I2C_EnableListen_IT(). When the master calls its
 * address, HAL_I2C_AddrCallback() starts the reception of the register
 * number (and the data that follow) or the transmission from that register.
 * The master stops with a NACK or a STOP: AF is how a slave learns that a
 * reading master has enough.
 */
#include <stdio.h>
#include "main.h"

#define SLAVE_ADDRESS (0x42 << 1)

UART_HandleTypeDef huart2;
I2C_HandleTypeDef hi2c1; /* master */
I2C_HandleTypeDef hi2c3; /* slave */

static volatile uint8_t regs[8] = {0xA5};
static uint8_t reg;      /* the register the next byte is for */
static uint8_t incoming; /* the byte being received */
static uint8_t first;    /* it is the register number */

static void MX_GPIO_Init(void);
static void MX_I2C1_Init(void);
static void MX_I2C3_Init(void);
static void MX_USART2_UART_Init(void);

/* ------------------------------------------------------------- slave */

void HAL_I2C_AddrCallback(I2C_HandleTypeDef *hi2c, uint8_t direction, uint16_t address)
{
  (void)address;
  if (direction == I2C_DIRECTION_TRANSMIT) /* the master transmits */
  {
    first = 1;
    HAL_I2C_Slave_Seq_Receive_IT(hi2c, &incoming, 1, I2C_NEXT_FRAME);
  }
  else
  {
    regs[2]++;
    HAL_I2C_Slave_Seq_Transmit_IT(hi2c, (uint8_t *)&regs[reg & 7], 1, I2C_NEXT_FRAME);
  }
}

void HAL_I2C_SlaveRxCpltCallback(I2C_HandleTypeDef *hi2c)
{
  if (first)
  {
    reg = incoming;
    first = 0;
  }
  else
  {
    if ((reg & 7) != 0) /* register 0 is read only */
    {
      regs[reg & 7] = incoming;
    }
    reg++;
    HAL_GPIO_WritePin(GPIOA, GPIO_PIN_5, regs[1] ? GPIO_PIN_SET : GPIO_PIN_RESET);
  }
  HAL_I2C_Slave_Seq_Receive_IT(hi2c, &incoming, 1, I2C_NEXT_FRAME);
}

void HAL_I2C_SlaveTxCpltCallback(I2C_HandleTypeDef *hi2c)
{
  reg++;
  HAL_I2C_Slave_Seq_Transmit_IT(hi2c, (uint8_t *)&regs[reg & 7], 1, I2C_NEXT_FRAME);
}

/* The transfer is over: wait for the next one. */
void HAL_I2C_ListenCpltCallback(I2C_HandleTypeDef *hi2c)
{
  HAL_I2C_EnableListen_IT(hi2c);
}

void HAL_I2C_ErrorCallback(I2C_HandleTypeDef *hi2c)
{
  if (hi2c->Instance == I2C3)
  {
    HAL_I2C_EnableListen_IT(hi2c);
  }
}

void I2C3_EV_IRQHandler(void)
{
  HAL_I2C_EV_IRQHandler(&hi2c3);
}

void I2C3_ER_IRQHandler(void)
{
  HAL_I2C_ER_IRQHandler(&hi2c3);
}

/* ------------------------------------------------------------ master */

int main(void)
{
  HAL_Init();
  SystemClock_Config();
  MX_GPIO_Init();
  MX_USART2_UART_Init();
  MX_I2C1_Init();
  MX_I2C3_Init();
  HAL_I2C_EnableListen_IT(&hi2c3);

  uint8_t id = 0;
  if (HAL_I2C_IsDeviceReady(&hi2c1, SLAVE_ADDRESS, 2, 10) != HAL_OK)
  {
    printf("no device at 0x42: check the two wires and the pull-ups\r\n");
  }
  HAL_I2C_Mem_Read(&hi2c1, SLAVE_ADDRESS, 0, I2C_MEMADD_SIZE_8BIT, &id, 1, 10);
  printf("I2C1 found the slave on I2C3: id 0x%02X\r\n", id);

  uint8_t led = 0;
  while (1)
  {
    led = !led;
    uint8_t out[3] = {led, 0, (uint8_t)HAL_GetTick()}, in[4] = {0};
    HAL_StatusTypeDef w = HAL_I2C_Mem_Write(&hi2c1, SLAVE_ADDRESS, 1, I2C_MEMADD_SIZE_8BIT, &out[0], 1, 10);
    HAL_StatusTypeDef x = HAL_I2C_Mem_Write(&hi2c1, SLAVE_ADDRESS, 3, I2C_MEMADD_SIZE_8BIT, &out[2], 1, 10);
    HAL_StatusTypeDef r = HAL_I2C_Mem_Read(&hi2c1, SLAVE_ADDRESS, 0, I2C_MEMADD_SIZE_8BIT, in, 4, 10);
    if (w == HAL_OK && x == HAL_OK && r == HAL_OK)
    {
      printf("wrote LED=%u, 0x%02X; read id 0x%02X LED=%u reads=%u 0x%02X\r\n",
             led, out[2], in[0], in[1], in[2], in[3]);
    }
    else
    {
      printf("transfer failed: error 0x%lX\r\n", (unsigned long)HAL_I2C_GetError(&hi2c1));
    }
    HAL_Delay(500);
  }
}

/* ------------------------------------------------------- peripherals */

static void MX_GPIO_Init(void)
{
  GPIO_InitTypeDef g = {0};
  __HAL_RCC_GPIOA_CLK_ENABLE();
  g.Pin = GPIO_PIN_5; /* LD2 */
  g.Mode = GPIO_MODE_OUTPUT_PP;
  g.Pull = GPIO_NOPULL;
  g.Speed = GPIO_SPEED_FREQ_LOW;
  HAL_GPIO_Init(GPIOA, &g);
}

static void MX_I2C1_Init(void)
{
  hi2c1.Instance = I2C1;
  hi2c1.Init.ClockSpeed = 100000;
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

static void MX_I2C3_Init(void)
{
  hi2c3.Instance = I2C3;
  hi2c3.Init = hi2c1.Init;
  hi2c3.Init.OwnAddress1 = SLAVE_ADDRESS;
  if (HAL_I2C_Init(&hi2c3) != HAL_OK)
  {
    Error_Handler();
  }
}

void HAL_I2C_MspInit(I2C_HandleTypeDef *hi2c)
{
  GPIO_InitTypeDef g = {0};
  g.Mode = GPIO_MODE_AF_OD;
  g.Pull = GPIO_NOPULL; /* the resistors on the breadboard */
  g.Speed = GPIO_SPEED_FREQ_VERY_HIGH;
  __HAL_RCC_GPIOA_CLK_ENABLE();
  __HAL_RCC_GPIOB_CLK_ENABLE();
  __HAL_RCC_GPIOC_CLK_ENABLE();
  if (hi2c->Instance == I2C1)
  {
    g.Pin = GPIO_PIN_8 | GPIO_PIN_9; /* PB8 = SCL, PB9 = SDA */
    g.Alternate = GPIO_AF4_I2C1;
    HAL_GPIO_Init(GPIOB, &g);
    __HAL_RCC_I2C1_CLK_ENABLE();
  }
  else if (hi2c->Instance == I2C3)
  {
    g.Alternate = GPIO_AF4_I2C3;
    g.Pin = GPIO_PIN_8; /* PA8 = SCL */
    HAL_GPIO_Init(GPIOA, &g);
    g.Pin = GPIO_PIN_9; /* PC9 = SDA */
    HAL_GPIO_Init(GPIOC, &g);
    __HAL_RCC_I2C3_CLK_ENABLE();
    HAL_NVIC_SetPriority(I2C3_EV_IRQn, 0, 0);
    HAL_NVIC_EnableIRQ(I2C3_EV_IRQn);
    HAL_NVIC_SetPriority(I2C3_ER_IRQn, 0, 0);
    HAL_NVIC_EnableIRQ(I2C3_ER_IRQn);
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
