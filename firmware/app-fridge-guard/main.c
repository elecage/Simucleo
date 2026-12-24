/*
 * Fridge guard: door left open, or too warm inside?
 *
 *   D2   reed switch on the door to GND (high = open)
 *   A0   TMP36 inside (0.5 V + 10 mV/°C)
 *   D6   red LED, D8 passive buzzer
 *   D15/D14  16×2 LCD 0x27
 */
#include "kit.h"

int main(void)
{
  uint32_t opened = 0, warm_since = 0, t = 0;
  bool was_open = false;
  int openings = 0;
  float c = 0;
  kit_init();
  pin_in_pullup(D2);
  pin_out(D6);
  lcd_init();
  c = (adc_volts(A0) - 0.5f) * 100;
  printf("Fridge guard\r\n");
  while (1)
  {
    bool open = pin_read(D2);
    c += ((adc_volts(A0) - 0.5f) * 100 - c) * 0.05f;
    if (open != was_open)
    {
      was_open = open;
      if (open)
      {
        opened = millis();
        openings++;
      }
      else
      {
        printf("closed after %.1f s\r\n", (float)(millis() - opened) / 1000);
      }
    }
    if (c < 8)
    {
      warm_since = millis();
    }
    uint32_t open_ms = open ? millis() - opened : 0;
    bool door_alarm = open_ms > 5000, warm_alarm = millis() - warm_since > 5000;
    /* The longer the door is open, the more often it beeps. */
    uint32_t period = open_ms > 15000 ? 300 : 1000;
    pin_write(D6, door_alarm || warm_alarm);
    tone(D8, door_alarm && millis() % period < 100 ? 2200 : warm_alarm && millis() % 3000 < 300 ? 900 : 0);
    if (every(&t, 500))
    {
      lcd_print(0, "%.1f C  open %d", c, openings);
      lcd_print(1, door_alarm ? "Close the door!" : warm_alarm ? "Too warm!" : open ? "Door open" : "OK");
      static int n;
      if (++n % 4 == 0)
      {
        printf("%.1f C, door %s%s%s\r\n", c, open ? "open" : "closed", door_alarm ? ", CLOSE THE DOOR" : "", warm_alarm ? ", TOO WARM" : "");
      }
    }
    wait_ms(10);
  }
}
