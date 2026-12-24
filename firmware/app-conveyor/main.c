/*
 * Conveyor belt that counts and sorts parcels by weight.
 *
 *   D3/D4  motor driver IA (PWM) / IB: the belt
 *   D2     IR sensor: a parcel is on the scale (low)
 *   D7/D8  HX711 SCK/DT: the scale under the belt
 *   D9     servo: pushes heavy parcels off
 *   D6     red LED: heavy
 *   D5     button to GND: stop / go (emergency stop)
 */
#include "kit.h"

#define HEAVY_G 1000

typedef enum { RUN, WEIGH, PASS } State;

int main(void)
{
  static Button stop = {D5};
  State state = RUN;
  bool halted = false;
  int light = 0, heavy = 0, n = 0;
  float sum = 0, speed = 0;
  int32_t raw;
  uint32_t since = 0;
  kit_init();
  pin_in(D2);
  pin_out(D4);
  pin_out(D6);
  pwm_init(D3, 1000);
  servo_init(D9);
  servo_write(D9, 0);
  hx711_init(D7, D8);
  printf("Conveyor: heavy is over %d g\r\n", HEAVY_G);
  while (1)
  {
    bool parcel = !pin_read(D2);
    if (button_pressed(&stop))
    {
      halted = !halted;
      printf(halted ? "STOP\r\n" : "go\r\n");
    }
    bool fresh = hx711_read(&raw);
    if (!halted)
    {
      switch (state)
      {
        case RUN:
          if (parcel)
          {
            state = WEIGH;
            since = millis();
            n = 0;
            sum = 0;
          }
          break;
        case WEIGH: /* standing still; the first half second swings */
          if (fresh && millis() - since > 500)
          {
            sum += ((float)raw - 84210) / 420;
            n++;
          }
          if (n >= 5)
          {
            bool is_heavy = sum / (float)n > HEAVY_G;
            is_heavy ? heavy++ : light++;
            printf("%.0f g: %s (light %d, heavy %d)\r\n", sum / (float)n, is_heavy ? "heavy" : "light", light, heavy);
            pin_write(D6, is_heavy);
            servo_write(D9, is_heavy ? 90 : 0);
            state = PASS;
          }
          break;
        case PASS:
          if (!parcel)
          {
            servo_write(D9, 0);
            pin_write(D6, 0);
            state = RUN;
          }
          break;
      }
    }
    float want = halted || state == WEIGH ? 0 : 0.7f;
    speed = want == 0 ? 0 : speed + clampf(want - speed, 0, 0.02f); /* soft start, hard stop */
    pwm_write(D3, speed);
    wait_ms(10);
  }
}
