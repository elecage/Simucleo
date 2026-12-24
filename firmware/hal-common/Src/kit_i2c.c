/* kit: the I2C1 bus and the sensors and memory on it. See kit.h. */
#include "kit.h"

static I2C_HandleTypeDef hi2c1;

void I2C1_EV_IRQHandler(void) { HAL_I2C_EV_IRQHandler(&hi2c1); }
void I2C1_ER_IRQHandler(void) { HAL_I2C_ER_IRQHandler(&hi2c1); }

void i2c_init(void)
{
  if (hi2c1.Instance != NULL)
  {
    return;
  }
  __HAL_RCC_I2C1_CLK_ENABLE();
  GPIO_InitTypeDef g = {0};
  g.Pin = GPIO_PIN_8 | GPIO_PIN_9; /* PB8 = SCL (D15), PB9 = SDA (D14) */
  g.Mode = GPIO_MODE_AF_OD;
  g.Pull = GPIO_PULLUP;
  g.Speed = GPIO_SPEED_FREQ_VERY_HIGH;
  g.Alternate = GPIO_AF4_I2C1;
  HAL_GPIO_Init(GPIOB, &g);
  hi2c1.Instance = I2C1;
  hi2c1.Init.ClockSpeed = 400000;
  hi2c1.Init.DutyCycle = I2C_DUTYCYCLE_2;
  hi2c1.Init.AddressingMode = I2C_ADDRESSINGMODE_7BIT;
  hi2c1.Init.DualAddressMode = I2C_DUALADDRESS_DISABLE;
  hi2c1.Init.GeneralCallMode = I2C_GENERALCALL_DISABLE;
  hi2c1.Init.NoStretchMode = I2C_NOSTRETCH_DISABLE;
  if (HAL_I2C_Init(&hi2c1) != HAL_OK)
  {
    Error_Handler();
  }
  HAL_NVIC_EnableIRQ(I2C1_EV_IRQn);
  HAL_NVIC_EnableIRQ(I2C1_ER_IRQn);
}

/* Says once per address that nothing answered: usually a wiring mistake. */
static bool answered(uint8_t addr, HAL_StatusTypeDef s)
{
  static uint32_t told[4];
  if (s != HAL_OK && !(told[addr / 32] & 1u << addr % 32))
  {
    told[addr / 32] |= 1u << addr % 32;
    printf("I2C 0x%02X: no answer, check the wiring\r\n", addr);
  }
  return s == HAL_OK;
}

bool i2c_write(uint8_t addr, const void *data, int n)
{
  i2c_init();
  if (n > 16) /* a page of a display: the CPU sleeps between the bytes */
  {
    uint32_t t0 = millis();
    HAL_StatusTypeDef s = HAL_I2C_Master_Transmit_IT(&hi2c1, addr << 1, (uint8_t *)data, (uint16_t)n);
    while (s == HAL_OK && HAL_I2C_GetState(&hi2c1) != HAL_I2C_STATE_READY)
    {
      if (millis() - t0 > 100)
      {
        s = HAL_TIMEOUT;
      }
      __WFI();
    }
    if (s == HAL_OK && HAL_I2C_GetError(&hi2c1) != HAL_I2C_ERROR_NONE)
    {
      s = HAL_ERROR;
    }
    return answered(addr, s);
  }
  return answered(addr, HAL_I2C_Master_Transmit(&hi2c1, addr << 1, (uint8_t *)data, (uint16_t)n, 100));
}

bool i2c_read(uint8_t addr, void *data, int n)
{
  i2c_init();
  return answered(addr, HAL_I2C_Master_Receive(&hi2c1, addr << 1, data, (uint16_t)n, 100));
}

bool i2c_reg_write(uint8_t addr, uint8_t reg, uint8_t value)
{
  uint8_t b[2] = {reg, value};
  return i2c_write(addr, b, 2);
}

bool i2c_reg_read(uint8_t addr, uint8_t reg, void *data, int n)
{
  i2c_init();
  return answered(addr, HAL_I2C_Mem_Read(&hi2c1, addr << 1, reg, I2C_MEMADD_SIZE_8BIT, data, (uint16_t)n, 100));
}

/* ------------------------------------------------------------ AHT20 */

bool aht20_read(float *celsius, float *humidity)
{
  static const uint8_t init[3] = {0xBE, 0x08, 0x00}, measure[3] = {0xAC, 0x33, 0x00};
  uint8_t r[6];
  if (!i2c_read(0x38, r, 1))
  {
    return false;
  }
  if (!(r[0] & 0x08)) /* not calibrated yet */
  {
    i2c_write(0x38, init, 3);
    wait_ms(10);
  }
  if (!i2c_write(0x38, measure, 3))
  {
    return false;
  }
  wait_ms(80);
  if (!i2c_read(0x38, r, 6) || (r[0] & 0x80))
  {
    return false;
  }
  uint32_t h = (uint32_t)r[1] << 12 | (uint32_t)r[2] << 4 | r[3] >> 4;
  uint32_t t = (uint32_t)(r[3] & 0x0F) << 16 | (uint32_t)r[4] << 8 | r[5];
  if (humidity != NULL)
  {
    *humidity = (float)h * 100.0f / 1048576.0f;
  }
  if (celsius != NULL)
  {
    *celsius = (float)t * 200.0f / 1048576.0f - 50.0f;
  }
  return true;
}

/* ----------------------------------------------------------- DS3231 */

static int from_bcd(uint8_t b) { return (b >> 4) * 10 + (b & 0x0F); }
static uint8_t to_bcd(int v) { return (uint8_t)(v / 10 << 4 | v % 10); }

bool rtc_read(Clock *c)
{
  uint8_t r[7];
  if (!i2c_reg_read(0x68, 0, r, 7))
  {
    return false;
  }
  c->second = from_bcd(r[0] & 0x7F);
  c->minute = from_bcd(r[1] & 0x7F);
  c->hour = from_bcd(r[2] & 0x3F);
  c->weekday = r[3] & 7;
  c->day = from_bcd(r[4] & 0x3F);
  c->month = from_bcd(r[5] & 0x1F);
  c->year = 2000 + from_bcd(r[6]);
  return true;
}

bool rtc_write(const Clock *c)
{
  uint8_t b[8] = {0, to_bcd(c->second), to_bcd(c->minute), to_bcd(c->hour), (uint8_t)c->weekday,
                  to_bcd(c->day), to_bcd(c->month), to_bcd(c->year % 100)};
  return i2c_write(0x68, b, 8);
}

/* --------------------------------------------------- BH1750, INA219 */

bool bh1750_read(float *lux)
{
  static bool on;
  uint8_t r[2];
  if (!on)
  {
    uint8_t power = 0x01, mode = 0x10; /* continuous, 1 lx */
    on = i2c_write(0x23, &power, 1) && i2c_write(0x23, &mode, 1);
    wait_ms(180);
  }
  if (!i2c_read(0x23, r, 2))
  {
    on = false;
    return false;
  }
  *lux = (float)(r[0] << 8 | r[1]) / 1.2f;
  return true;
}

bool ina219_read(float *volts, float *milliamps)
{
  uint8_t r[2];
  if (!i2c_reg_read(0x40, 0x02, r, 2))
  {
    return false;
  }
  *volts = (float)((r[0] << 8 | r[1]) >> 3) * 0.004f;
  if (!i2c_reg_read(0x40, 0x01, r, 2))
  {
    return false;
  }
  /* 10 µV per bit over the 0.1 Ω shunt: 0.1 mA per bit. */
  *milliamps = (float)(int16_t)(r[0] << 8 | r[1]) * 0.1f;
  return true;
}

/* --------------------------------------------------------- MPU-6050 */

bool mpu_init(void)
{
  /* Awake, ±250 °/s, ±2 g. */
  return i2c_reg_write(0x68, 0x6B, 0) && i2c_reg_write(0x68, 0x1B, 0) && i2c_reg_write(0x68, 0x1C, 0);
}

bool mpu_read(Motion *m)
{
  uint8_t r[14];
  if (!i2c_reg_read(0x68, 0x3B, r, 14))
  {
    return false;
  }
  float v[7];
  for (int i = 0; i < 7; i++)
  {
    v[i] = (float)(int16_t)(r[2 * i] << 8 | r[2 * i + 1]);
  }
  m->ax = v[0] / 16384, m->ay = v[1] / 16384, m->az = v[2] / 16384;
  m->gx = v[4] / 131, m->gy = v[5] / 131, m->gz = v[6] / 131;
  m->roll = atan2f(m->ay, m->az) * 57.2958f;
  m->pitch = atan2f(-m->ax, sqrtf(m->ay * m->ay + m->az * m->az)) * 57.2958f;
  return true;
}

/* ---------------------------------------------------------- AT24C32 */

#define EEPROM 0x57

/* Busy for some milliseconds after a write: ask until it answers. */
static bool eeprom_ready(void)
{
  i2c_init();
  HAL_StatusTypeDef s;
  uint32_t t0 = millis();
  do
  {
    s = HAL_I2C_IsDeviceReady(&hi2c1, EEPROM << 1, 1, 10);
  } while (s != HAL_OK && millis() - t0 <= 10);
  return answered(EEPROM, s);
}

bool eeprom_read(uint16_t at, void *data, int n)
{
  return eeprom_ready() &&
         HAL_I2C_Mem_Read(&hi2c1, EEPROM << 1, at, I2C_MEMADD_SIZE_16BIT, data, (uint16_t)n, 200) == HAL_OK;
}

bool eeprom_write(uint16_t at, const void *data, int n)
{
  const uint8_t *p = data;
  while (n > 0)
  {
    int part = 32 - at % 32; /* a write must stay inside a page */
    if (part > n)
    {
      part = n;
    }
    if (!eeprom_ready() ||
        HAL_I2C_Mem_Write(&hi2c1, EEPROM << 1, at, I2C_MEMADD_SIZE_16BIT, (uint8_t *)p, (uint16_t)part, 100) != HAL_OK)
    {
      return false;
    }
    at = (uint16_t)(at + part);
    p += part;
    n -= part;
  }
  return eeprom_ready();
}

/* ---------------------------------------------------------- PCA9685 */

bool pca_init(void)
{
  /* Asleep to set the prescaler: 25 MHz / 4096 / 50 Hz − 1 = 121. */
  bool ok = i2c_reg_write(0x40, 0x00, 0x10) && i2c_reg_write(0x40, 0xFE, 121) && i2c_reg_write(0x40, 0x00, 0x20);
  wait_ms(1);
  return ok;
}

bool pca_servo(int channel, float degrees)
{
  /* 0.5–2.5 ms of the 20 ms period, in 1/4096. */
  uint16_t off = (uint16_t)((0.5f + clampf(degrees, 0, 180) / 90.0f) / 20.0f * 4096.0f);
  uint8_t b[5] = {(uint8_t)(0x06 + 4 * channel), 0, 0, (uint8_t)off, (uint8_t)(off >> 8)};
  return i2c_write(0x40, b, 5);
}
