/*
 * Pill box: reminds you at the right time until the lid has been opened.
 *
 *   D15/D14  DS3231 clock 0x68, 16×2 LCD 0x27
 *   D2   reed switch on the lid to GND (high = open)
 *   D6   LED, D8 passive buzzer
 *   B1   a dose in 5 s, to try it
 *
 * Console: "dose 08:30" adds a time (up to 6).
 */
#include "kit.h"

int main(void)
{
  static Button demo = {BUTTON};
  int dose[6] = {8 * 3600, 13 * 3600, 19 * 3600}, doses = 3, due = -1, last = -1, taken = 0;
  uint32_t t = 0;
  char line[24];
  Clock c = {0};
  kit_init();
  pin_in_pullup(D2);
  pin_out(D6);
  lcd_init();
  printf("Pill box: dose HH:MM adds a time\r\n");
  while (1)
  {
    int now = last, h, m;
    if (every(&t, 200) && rtc_read(&c))
    {
      now = (c.hour * 60 + c.minute) * 60 + c.second;
      lcd_print(0, "%02d:%02d:%02d", c.hour, c.minute, c.second);
      lcd_print(1, due >= 0 ? "Take your pills!" : "Taken: %d", taken);
    }
    if (button_pressed(&demo) && doses < 6)
    {
      dose[doses++] = (last + 5) % 86400;
      printf("a dose in 5 s\r\n");
    }
    if (console_line(line, sizeof line) && sscanf(line, "dose %d:%d", &h, &m) == 2 && doses < 6)
    {
      dose[doses++] = (h % 24 * 60 + m % 60) * 60;
      printf("dose at %02d:%02d\r\n", h % 24, m % 60);
    }
    /* A dose is due when its time lies between the last look and this one. */
    for (int i = 0; i < doses && last >= 0 && now > last; i++)
    {
      if (dose[i] > last && dose[i] <= now)
      {
        due = i;
        printf("time for dose %d\r\n", i + 1);
      }
    }
    last = now;
    if (due >= 0 && pin_read(D2))
    {
      due = -1;
      taken++;
      printf("lid opened: taken (%d)\r\n", taken);
    }
    pin_write(D6, due >= 0 && millis() / 250 % 2);
    tone(D8, due >= 0 && millis() % 1500 < 150 ? 1200 : 0);
    wait_ms(10);
  }
}
