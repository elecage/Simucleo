/*
 * Automatic curtain: closes in strong sun, opens when it gets darker.
 *
 *   D15/D14  BH1750 light sensor 0x23
 *   D9   servo that pulls the curtain (0° closed, 180° open)
 *   D4   button to GND: automatic → open → closed → automatic
 *
 * Two limits (hysteresis) keep it from moving to and fro near one value.
 */
#include "kit.h"

#define CLOSE_ABOVE 1000
#define OPEN_BELOW 600

int main(void)
{
  static Button btn = {D4};
  static const char *const MODES[] = {"automatic", "open", "closed"};
  int mode = 0;
  bool open = true;
  float position = 180, lux = 0;
  uint32_t t = 0;
  kit_init();
  servo_init(D9);
  printf("Automatic curtain\r\n");
  while (1)
  {
    if (button_pressed(&btn))
    {
      mode = (mode + 1) % 3;
      printf("mode: %s\r\n", MODES[mode]);
    }
    if (every(&t, 500) && bh1750_read(&lux))
    {
      printf("%.0f lx, curtain %s\r\n", lux, open ? "open" : "closed");
    }
    if (mode != 0)
    {
      open = mode == 1;
    }
    else if (lux > CLOSE_ABOVE)
    {
      open = false;
    }
    else if (lux < OPEN_BELOW)
    {
      open = true;
    }
    position += clampf((open ? 180.0f : 0.0f) - position, -1.5f, 1.5f); /* gently */
    servo_write(D9, position);
    wait_ms(20);
  }
}
