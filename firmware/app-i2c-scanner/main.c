/*
 * I2C scanner: lists what answers on the bus, with likely names.
 *
 *   D15 SCL, D14 SDA. Connect any I2C modules; B1 scans again.
 */
#include "kit.h"

static const struct { uint8_t addr; const char *name; } KNOWN[] = {
    {0x23, "BH1750 light sensor"},  {0x27, "PCF8574 LCD backpack"}, {0x38, "AHT20 temperature/humidity"},
    {0x3C, "SSD1306 OLED"},         {0x40, "PCA9685 or INA219"},    {0x57, "AT24C32 EEPROM"},
    {0x68, "DS3231 or MPU-6050"},   {0x76, "BMP280 pressure"},      {0x77, "BMP280 pressure"},
};

/* An address alone, answered or not, without i2c_read()'s message. */
static bool answers(uint8_t addr)
{
  I2C1->CR1 |= I2C_CR1_START;
  uint32_t t0 = micros();
  while (!(I2C1->SR1 & I2C_SR1_SB) && micros() - t0 < 1000)
  {
  }
  I2C1->DR = (uint8_t)(addr << 1);
  t0 = micros();
  while (!(I2C1->SR1 & (I2C_SR1_ADDR | I2C_SR1_AF)) && micros() - t0 < 1000)
  {
  }
  bool ok = I2C1->SR1 & I2C_SR1_ADDR;
  (void)I2C1->SR2; /* clears ADDR */
  I2C1->SR1 = ~I2C_SR1_AF;
  I2C1->CR1 |= I2C_CR1_STOP;
  wait_us(50);
  return ok;
}

static void scan(void)
{
  int found = 0;
  printf("     0  1  2  3  4  5  6  7  8  9  A  B  C  D  E  F\r\n");
  uint8_t list[16];
  for (int a = 0; a < 0x80; a++)
  {
    if (a % 16 == 0)
    {
      printf("%02X: ", a);
    }
    bool ok = a >= 8 && a < 0x78 && answers((uint8_t)a); /* the rest is reserved */
    printf(ok ? "%02X " : a < 8 || a >= 0x78 ? "   " : "-- ", a);
    if (ok && found < 16)
    {
      list[found++] = (uint8_t)a;
    }
    if (a % 16 == 15)
    {
      printf("\r\n");
    }
  }
  for (int i = 0; i < found; i++)
  {
    const char *name = "?";
    for (unsigned k = 0; k < sizeof KNOWN / sizeof KNOWN[0]; k++)
    {
      name = KNOWN[k].addr == list[i] ? KNOWN[k].name : name;
    }
    printf("0x%02X  %s\r\n", list[i], name);
  }
  printf("%d device(s). B1 scans again.\r\n", found);
}

int main(void)
{
  static Button b1 = {BUTTON};
  kit_init();
  i2c_init();
  I2C1->CR1 |= I2C_CR1_PE;
  scan();
  while (1)
  {
    if (button_pressed(&b1))
    {
      scan();
    }
    wait_ms(10);
  }
}
