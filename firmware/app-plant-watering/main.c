/*
 * Automatic plant watering: measure, water a little, wait, measure again.
 *
 *   A0  soil sensor AO of the plant pot (2.8 V dry … 1.2 V wet)
 *   D7  relay IN (low = on) → pump of the pot, 5 V
 *   D6  LED: watering
 *   D4  button to GND: water now
 *
 * Water needs time to spread, so it is given in short portions. Ten
 * portions without effect mean an empty tank: it stops and says so.
 */
#include "kit.h"

#define START_BELOW 35
#define STOP_ABOVE 55
#define PUMP_MS 1000
#define SOAK_MS 1500

static float moisture(void) { return clampf((2.8f - adc_volts(A0)) / 1.6f * 100, 0, 100); }

int main(void)
{
  static Button now = {D4};
  bool watering = false, fault = false;
  int portions = 0;
  float before = 0;
  uint32_t t = 0;
  kit_init();
  pin_out(D6);
  pin_out(D7);
  pin_write(D7, 1);
  printf("Plant watering: %d-%d %%\r\n", START_BELOW, STOP_ABOVE);
  while (1)
  {
    float m = moisture();
    if (every(&t, 2000))
    {
      printf("soil %.0f %%%s\r\n", m, fault ? "  TANK EMPTY?" : "");
    }
    if (button_pressed(&now))
    {
      fault = false;
      watering = true;
      portions = 0;
      before = m;
    }
    if (!watering && !fault && m < START_BELOW)
    {
      watering = true;
      portions = 0;
      before = m;
      printf("dry (%.0f %%): watering\r\n", m);
    }
    if (watering)
    {
      pin_write(D6, 1);
      pin_write(D7, 0);
      wait_ms(PUMP_MS);
      pin_write(D7, 1);
      pin_write(D6, 0);
      wait_ms(SOAK_MS);
      m = moisture();
      portions++;
      if (m >= STOP_ABOVE)
      {
        watering = false;
        printf("done: %.0f %% after %d portions\r\n", m, portions);
      }
      else if (portions >= 10 && m < before + 5)
      {
        watering = false;
        fault = true;
      }
    }
    wait_ms(20);
  }
}
