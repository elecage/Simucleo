/*
 * Water tank level control, as on a roof: fill at 30 %, stop at 80 %.
 *
 *   A0  level sensor of the tank (0–3 V = 0–100 %)
 *   D7  relay 1 IN (low = on) → pump     D8  relay 2 IN → drain valve
 *   D9/D10  TM1637 CLK/DIO: level in %
 *   D6  red LED: fault
 *   D4  button to GND: empty the tank (cleaning)
 *
 * If the level does not rise while the pump runs, the pump is stopped:
 * running dry would destroy it.
 */
#include "kit.h"

typedef enum { WAIT, FILL, DRAIN, FAULT } State;
static const char *const NAMES[] = {"waiting", "filling", "draining", "FAULT: no water comes in"};

int main(void)
{
  static Button clean = {D4};
  State state = WAIT, shown = FAULT;
  float mark = 0;
  uint32_t marked = 0, t = 0;
  kit_init();
  pin_out(D6);
  pin_out(D7);
  pin_out(D8);
  tm1637_init(D9, D10);
  while (1)
  {
    float level = clampf(adc_volts(A0) / 3 * 100, 0, 100);
    if (button_pressed(&clean))
    {
      state = state == DRAIN ? WAIT : DRAIN; /* also clears a fault */
    }
    if (state == WAIT && level < 30)
    {
      state = FILL;
      mark = level;
      marked = millis();
    }
    if (state == FILL)
    {
      if (level >= 80)
      {
        state = WAIT;
      }
      else if (level > mark + 2)
      {
        mark = level;
        marked = millis();
      }
      else if (millis() - marked > 5000)
      {
        state = FAULT;
      }
    }
    if (state == DRAIN && level < 2)
    {
      state = WAIT;
    }
    pin_write(D7, state != FILL);
    pin_write(D8, state != DRAIN);
    pin_write(D6, state == FAULT && millis() / 250 % 2);
    if (state != shown)
    {
      shown = state;
      printf("%.0f %%: %s\r\n", level, NAMES[state]);
    }
    if (every(&t, 500))
    {
      tm1637_number((int)(level + 0.5f));
      static int n;
      if (++n % 4 == 0)
      {
        printf("%.0f %%\r\n", level);
      }
    }
    wait_ms(20);
  }
}
