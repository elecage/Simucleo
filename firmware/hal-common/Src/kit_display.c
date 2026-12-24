/* kit: SSD1306 OLED and HD44780 character LCD on I2C1. See kit.h. */
#include <stdarg.h>
#include "kit.h"

extern const uint8_t font5x7[95][5];

/* ------------------------------------------------------------- OLED */

#define OLED 0x3C
static uint8_t fb[8][128]; /* the display, page by page */

bool oled_init(void)
{
  static const uint8_t init[] = {0x00, /* commands follow */
                                 0xAE, 0xD5, 0x80, 0xA8, 0x3F, 0xD3, 0x00, 0x40, 0x8D, 0x14, 0x20, 0x00, 0xA1,
                                 0xC8, 0xDA, 0x12, 0x81, 0xCF, 0xD9, 0xF1, 0xDB, 0x40, 0xA4, 0xA6, 0xAF};
  oled_clear();
  return i2c_write(OLED, init, sizeof init);
}

void oled_clear(void) { memset(fb, 0, sizeof fb); }

void oled_pixel(int x, int y, bool on)
{
  if (x < 0 || x >= 128 || y < 0 || y >= 64)
  {
    return;
  }
  if (on)
  {
    fb[y / 8][x] |= (uint8_t)(1 << y % 8);
  }
  else
  {
    fb[y / 8][x] &= (uint8_t)~(1 << y % 8);
  }
}

void oled_line(int x0, int y0, int x1, int y1)
{
  int n = abs(x1 - x0) > abs(y1 - y0) ? abs(x1 - x0) : abs(y1 - y0);
  for (int i = 0; i <= n; i++)
  {
    oled_pixel(x0 + (n ? (x1 - x0) * i / n : 0), y0 + (n ? (y1 - y0) * i / n : 0), true);
  }
}

void oled_rect(int x, int y, int w, int h, bool filled)
{
  for (int i = 0; i < w; i++)
  {
    for (int j = 0; j < h; j++)
    {
      if (filled || i == 0 || j == 0 || i == w - 1 || j == h - 1)
      {
        oled_pixel(x + i, y + j, true);
      }
    }
  }
}

void oled_bar(int x, int y, int w, int h, float fraction)
{
  oled_rect(x, y, w, h, false);
  oled_rect(x + 2, y + 2, (int)(clampf(fraction, 0, 1) * (float)(w - 4)), h - 4, true);
}

void oled_text(int x, int y, int scale, const char *fmt, ...)
{
  char s[40];
  va_list ap;
  va_start(ap, fmt);
  vsnprintf(s, sizeof s, fmt, ap);
  va_end(ap);
  for (const char *p = s; *p; p++, x += 6 * scale)
  {
    char c = (*p < 0x20 || *p > 0x7E) ? '?' : *p;
    for (int col = 0; col < 5; col++)
    {
      for (int row = 0; row < 7; row++)
      {
        if (font5x7[c - 0x20][col] & (1 << row))
        {
          oled_rect(x + col * scale, y + row * scale, scale, scale, true);
        }
      }
    }
  }
}

void oled_show(void)
{
  static const uint8_t window[] = {0x00, 0x21, 0, 127, 0x22, 0, 7};
  uint8_t buf[129];
  buf[0] = 0x40; /* data follows */
  if (!i2c_write(OLED, window, sizeof window))
  {
    return;
  }
  for (int page = 0; page < 8; page++)
  {
    memcpy(buf + 1, fb[page], 128);
    i2c_write(OLED, buf, sizeof buf);
  }
}

/* -------------------------------------------------------------- LCD */

#define LCD 0x27
/* PCF8574: P0 = RS, P2 = E, P3 = backlight, P4–P7 = D4–D7. */
static bool lcd_nibble(int nibble, int rs)
{
  uint8_t b = (uint8_t)(nibble << 4 | 0x08 | rs);
  uint8_t pulse[2] = {(uint8_t)(b | 0x04), b};
  return i2c_write(LCD, pulse, 2);
}

static bool lcd_byte(int b, int rs) { return lcd_nibble(b >> 4 & 15, rs) && lcd_nibble(b & 15, rs); }

bool lcd_init(void)
{
  static const uint8_t setup[] = {0x28, 0x0C, 0x06, 0x01}; /* 2 lines, on, move right, clear */
  wait_ms(50);
  for (int i = 0; i < 3; i++)
  {
    if (!lcd_nibble(3, 0))
    {
      return false;
    }
    wait_ms(5);
  }
  lcd_nibble(2, 0); /* 4-bit mode */
  for (unsigned i = 0; i < sizeof setup; i++)
  {
    lcd_byte(setup[i], 0);
  }
  wait_ms(2);
  return true;
}

void lcd_print(int row, const char *fmt, ...)
{
  char s[17];
  va_list ap;
  va_start(ap, fmt);
  int n = vsnprintf(s, sizeof s, fmt, ap);
  va_end(ap);
  lcd_byte(0x80 | (row ? 0x40 : 0), 0);
  for (int i = 0; i < 16; i++)
  {
    lcd_byte(i < n ? s[i] : ' ', 1);
  }
}
