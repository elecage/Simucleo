/*
 * Morse code key: tap letters, read them on the LCD.
 *
 *   D4  button to GND: the key
 *   D8  passive buzzer, D6 LED
 *   D15/D14  16×2 LCD 0x27
 *
 * Short tap = dot, long (over 200 ms) = dash, a pause ends the letter.
 * Console: any text is sent as Morse on the buzzer and LED.
 */
#include "kit.h"

/* A–Z and 0–9: a leading 1, then 0 = dot, 1 = dash. */
static const uint8_t CODE[36] = {0x05, 0x18, 0x1A, 0x0C, 0x02, 0x12, 0x0E, 0x10, 0x04, 0x17, 0x0D, 0x14,
                                 0x07, 0x06, 0x0F, 0x16, 0x1D, 0x0A, 0x08, 0x03, 0x09, 0x11, 0x0B, 0x19,
                                 0x1B, 0x1C, 0x3F, 0x2F, 0x27, 0x23, 0x21, 0x20, 0x30, 0x38, 0x3C, 0x3E};
#define DOT_MS 100

static void send(const char *s)
{
  for (; *s; s++)
  {
    char c = *s >= 'a' && *s <= 'z' ? (char)(*s - 32) : *s;
    int i = c >= 'A' && c <= 'Z' ? c - 'A' : c >= '0' && c <= '9' ? c - '0' + 26 : -1;
    if (i < 0)
    {
      wait_ms(7 * DOT_MS); /* between words */
      continue;
    }
    for (int bit = 30 - __builtin_clz(CODE[i]); bit >= 0; bit--)
    {
      pin_write(D6, 1);
      beep(D8, 700, CODE[i] >> bit & 1 ? 3 * DOT_MS : DOT_MS);
      pin_write(D6, 0);
      wait_ms(DOT_MS);
    }
    wait_ms(2 * DOT_MS);
  }
}

int main(void)
{
  static Button key = {D4};
  char text[17] = "", line[64];
  int n = 0;
  uint8_t code = 1;
  uint32_t changed = 0;
  bool was = false;
  kit_init();
  pin_out(D6);
  lcd_init();
  lcd_print(0, "Tap Morse code");
  printf("Morse key. Typed text is sent as Morse.\r\n");
  while (1)
  {
    bool down = button_down(&key);
    uint32_t now = millis();
    tone(D8, down ? 700 : 0);
    pin_write(D6, down);
    if (down != was)
    {
      if (!down && code < 0x40) /* released: dot or dash */
      {
        bool dash = now - changed > 200;
        code = (uint8_t)(code << 1 | dash);
        putchar(dash ? '-' : '.');
        fflush(stdout);
      }
      was = down;
      changed = now;
    }
    if (!down && code != 1 && now - changed > 500) /* the letter is complete */
    {
      char c = '?';
      for (int i = 0; i < 36; i++)
      {
        c = CODE[i] == code ? (char)(i < 26 ? 'A' + i : '0' + i - 26) : c;
      }
      printf(" %c\r\n", c);
      if (n == 16)
      {
        memmove(text, text + 1, 15);
        n--;
      }
      text[n++] = c;
      text[n] = 0;
      lcd_print(1, "%s", text);
      code = 1;
    }
    if (console_line(line, sizeof line))
    {
      printf("sending %s\r\n", line);
      send(line);
    }
    wait_ms(2);
  }
}
