/*
 * Fan with a remote control, three speeds and an off timer.
 *
 *   D2  IR receiver OUT (NEC remote)
 *   D3  motor driver IA (PWM), D4 IB (low)
 *   D9  TM1637 CLK, D10 DIO: speed and seconds left
 *
 *   1 2 3  speed      0  off      OK  +10 s on the timer (0 = no timer)
 */
#include "kit.h"

int main(void)
{
  int speed = 0;
  uint32_t off_at = 0, t = 0;
  float duty = 0;
  kit_init();
  ir_init(D2);
  pwm_init(D3, 1000);
  pin_out(D4);
  tm1637_init(D9, D10);
  printf("Remote fan: 1-3 speed, 0 off, OK timer\r\n");
  while (1)
  {
    int key = ir_key();
    if (key == 0x45 || key == 0x46 || key == 0x47) /* 1 2 3 */
    {
      speed = key - 0x44;
    }
    else if (key == 0x19) /* 0 */
    {
      speed = 0;
    }
    else if (key == 0x1C && speed > 0) /* OK */
    {
      off_at = (off_at ? off_at : millis()) + 10000;
    }
    if (speed == 0)
    {
      off_at = 0;
    }
    if (off_at && millis() >= off_at)
    {
      speed = 0;
      off_at = 0;
      printf("timer: off\r\n");
    }
    if (key >= 0)
    {
      printf("speed %d, timer %lu s\r\n", speed, off_at ? (unsigned long)(off_at - millis() + 999) / 1000 : 0ul);
    }
    /* Start softly; below 40 % the motor would only hum. */
    duty += clampf((speed ? 0.2f + 0.265f * (float)speed : 0) - duty, -0.02f, 0.02f);
    pwm_write(D3, duty);
    if (every(&t, 200))
    {
      char s[8];
      snprintf(s, sizeof s, "%d-%02lu", speed, off_at ? (unsigned long)(off_at - millis() + 999) / 1000 % 100 : 0ul);
      tm1637_text(s);
    }
    wait_ms(20);
  }
}
