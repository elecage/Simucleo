/*
 * Doorbell with a visitor log.
 *
 *   D3   touch button at the door
 *   D8   passive buzzer (chime), D6 LED (blinks for the hard of hearing)
 *   D15/D14  DS3231 clock 0x68, 16×2 LCD 0x27
 *   D4   button to GND: do not disturb (LED only)
 *   B1   prints the last visits
 */
#include "kit.h"

static Clock visits[8];
static int count;

int main(void)
{
  static Button quiet_btn = {D4}, list = {BUTTON};
  bool quiet = false;
  int touched = 0;
  uint32_t t = 0;
  kit_init();
  pin_in(D3);
  pin_out(D6);
  lcd_init();
  printf("Doorbell ready\r\n");
  while (1)
  {
    int touch = pin_read(D3);
    if (touch && !touched)
    {
      Clock *v = &visits[count++ % 8];
      rtc_read(v);
      printf("ding dong! visitor %d at %02d:%02d:%02d%s\r\n", count, v->hour, v->minute, v->second, quiet ? " (quiet)" : "");
      for (int i = 0; i < 2; i++)
      {
        pin_write(D6, 1);
        tone(D8, quiet ? 0 : i == 0 ? 659 : 523);
        wait_ms(400);
        pin_write(D6, 0);
        wait_ms(50);
      }
      tone(D8, 0);
    }
    touched = touch;
    if (button_pressed(&quiet_btn))
    {
      quiet = !quiet;
      printf("do not disturb: %s\r\n", quiet ? "on" : "off");
    }
    if (button_pressed(&list))
    {
      for (int i = count > 8 ? count - 8 : 0; i < count; i++)
      {
        Clock *v = &visits[i % 8];
        printf("%d. %04d-%02d-%02d %02d:%02d:%02d\r\n", i + 1, v->year, v->month, v->day, v->hour, v->minute, v->second);
      }
    }
    if (every(&t, 500))
    {
      Clock now;
      rtc_read(&now);
      lcd_print(0, "%02d:%02d:%02d %s", now.hour, now.minute, now.second, quiet ? "quiet" : "");
      lcd_print(1, "Visitors: %d", count);
    }
    wait_ms(10);
  }
}
