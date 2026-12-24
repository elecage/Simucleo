/* kit: the UID of a card on an RC522 (SPI1; SDA D10, RST D9). The
 * hal-rfid-rc522 example has a full driver that also reads blocks. */
#include "kit.h"

static SPI_HandleTypeDef hspi1;

enum { CommandReg = 0x01, ComIrqReg = 0x04, ErrorReg = 0x06, FIFODataReg = 0x09, FIFOLevelReg = 0x0A, BitFramingReg = 0x0D,
       TxControlReg = 0x14, TxASKReg = 0x15, ModeReg = 0x11, TModeReg = 0x2A, TPrescalerReg = 0x2B, TReloadRegH = 0x2C,
       TReloadRegL = 0x2D, VersionReg = 0x37 };

static uint8_t transfer(uint8_t addr, uint8_t value)
{
  uint8_t tx[2] = {addr, value}, r[2];
  pin_write(D10, 0);
  HAL_SPI_TransmitReceive(&hspi1, tx, r, 2, 10);
  pin_write(D10, 1);
  return r[1];
}

static void reg_write(uint8_t reg, uint8_t v) { transfer((uint8_t)(reg << 1), v); }
static uint8_t reg_read(uint8_t reg) { return transfer((uint8_t)(reg << 1 | 0x80), 0); }

/* Send `n` bytes (the last one `bits` bits, 0 = 8) to the card; its answer
 * goes to `reply`. Returns the number of bytes, 0 without one. */
static int transceive(const uint8_t *data, int n, int bits, uint8_t *reply, int size)
{
  reg_write(CommandReg, 0x00); /* idle */
  reg_write(ComIrqReg, 0x7F);
  reg_write(FIFOLevelReg, 0x80); /* flush */
  for (int i = 0; i < n; i++)
  {
    reg_write(FIFODataReg, data[i]);
  }
  reg_write(BitFramingReg, (uint8_t)bits);
  reg_write(CommandReg, 0x0C); /* transceive */
  reg_write(BitFramingReg, (uint8_t)(0x80 | bits)); /* StartSend */
  uint32_t t0 = millis();
  uint8_t irq;
  do
  {
    __WFI(); /* a card takes about a millisecond */
    irq = reg_read(ComIrqReg);
    if (irq & 0x01 || millis() - t0 > 30) /* timer: nobody answered */
    {
      return 0;
    }
  } while (!(irq & 0x30));
  if (reg_read(ErrorReg) & 0x13)
  {
    return 0;
  }
  int got = reg_read(FIFOLevelReg);
  for (int i = 0; i < got && i < size; i++)
  {
    reply[i] = reg_read(FIFODataReg);
  }
  return got;
}

bool rfid_init(void)
{
  __HAL_RCC_SPI1_CLK_ENABLE();
  GPIO_InitTypeDef g = {0};
  g.Pin = GPIO_PIN_5 | GPIO_PIN_6 | GPIO_PIN_7; /* PA5 SCK, PA6 MISO, PA7 MOSI */
  g.Mode = GPIO_MODE_AF_PP;
  g.Speed = GPIO_SPEED_FREQ_VERY_HIGH;
  g.Alternate = GPIO_AF5_SPI1;
  HAL_GPIO_Init(GPIOA, &g);
  pin_out(D10);
  pin_write(D10, 1);
  pin_out(D9);
  wait_ms(1);
  pin_write(D9, 1); /* out of reset */
  wait_ms(50);
  hspi1.Instance = SPI1;
  hspi1.Init.Mode = SPI_MODE_MASTER;
  hspi1.Init.NSS = SPI_NSS_SOFT;
  hspi1.Init.BaudRatePrescaler = SPI_BAUDRATEPRESCALER_16;
  hspi1.Init.CRCPolynomial = 10;
  if (HAL_SPI_Init(&hspi1) != HAL_OK)
  {
    Error_Handler();
  }
  uint8_t v = reg_read(VersionReg);
  if (v == 0x00 || v == 0xFF)
  {
    printf("RC522: no answer, check the wiring\r\n");
    return false;
  }
  reg_write(TModeReg, 0x80); /* a 25 ms timeout starts after sending */
  reg_write(TPrescalerReg, 0xA9);
  reg_write(TReloadRegH, 0x03);
  reg_write(TReloadRegL, 0xE8);
  reg_write(TxASKReg, 0x40);
  reg_write(ModeReg, 0x3D);
  reg_write(TxControlReg, (uint8_t)(reg_read(TxControlReg) | 0x03)); /* antenna on */
  return true;
}

uint32_t rfid_card(void)
{
  static uint32_t present;
  static int misses;
  uint8_t atqa[2], uid[5];
  const uint8_t wake = 0x52, anticollision[2] = {0x93, 0x20};
  if (transceive(&wake, 1, 7, atqa, 2) == 2 && transceive(anticollision, 2, 0, uid, 5) == 5)
  {
    uint32_t id = (uint32_t)uid[0] << 24 | (uint32_t)uid[1] << 16 | (uint32_t)uid[2] << 8 | uid[3];
    misses = 0;
    if (id != present)
    {
      present = id;
      return id;
    }
  }
  else if (++misses >= 3)
  {
    present = 0; /* taken away */
  }
  return 0;
}
