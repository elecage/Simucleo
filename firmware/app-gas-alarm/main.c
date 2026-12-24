/*
 * Gas leak alarm: ventilates early, sounds the alarm when it is dangerous.
 *
 *   A0  MQ-2 AO through a divider (10 kΩ over 20 kΩ: 5 V becomes 3.3 V)
 *   D2  MQ-2 DO: low above the module's own limit
 *   D7  relay IN (low = on) → 5 V fan
 *   D6  red LED, D8 passive buzzer
 *
 * The sensor's voltage in clean air is learnt in the first seconds; what
 * counts is how far it has risen above that.
 */
#include "kit.h"

int main(void)
{
  kit_init();
  pin_in(D2);
  pin_out(D6);
  pin_out(D7);
  pin_write(D7, 1);
  printf("warming up\r\n");
  float clean = 0;
  for (int i = 0; i < 20; i++)
  {
    wait_ms(100);
    clean += adc_volts(A0) / 20;
  }
  printf("clean air: %.2f V\r\n", clean);
  int level = 0;
  uint32_t t = 0;
  while (1)
  {
    float rise = adc_volts(A0) - clean;
    int now = !pin_read(D2) || rise > 1.2f ? 2 : rise > 0.4f ? 1 : 0;
    /* Up at once, down only when it is clearly better. */
    if (now > level || (now < level && rise < (level == 2 ? 0.9f : 0.25f)))
    {
      level = now;
      static const char *const NAMES[] = {"normal", "ventilating", "GAS ALARM"};
      printf("%s\r\n", NAMES[level]);
    }
    pin_write(D7, level == 0);
    pin_write(D6, level == 2 || (level == 1 && millis() / 500 % 2));
    tone(D8, level == 2 ? (millis() / 200 % 2 ? 2000 : 1400) : 0);
    if (every(&t, 1000))
    {
      printf("+%.2f V\r\n", rise);
    }
    wait_ms(20);
  }
}
