/*
 * Water leak guard: closes the main valve when the floor gets wet.
 *
 *   A0  water sensor under the washing machine (wetter = higher)
 *   D7  relay IN (low = on) → solenoid that holds the valve open
 *   D5  green LED (water on), D6 red LED (leak), D8 passive buzzer
 *   D4  button to GND: opens the valve again after the floor is dry
 *
 * The valve needs power to stay open: in a power cut it closes by itself.
 */
#include "kit.h"

#define WET 700

int main(void)
{
  static Button reset = {D4};
  bool leak = false;
  int wet_for = 0;
  uint32_t t = 0;
  kit_init();
  pin_out(D5);
  pin_out(D6);
  pin_out(D7);
  printf("Leak guard: valve open\r\n");
  while (1)
  {
    int level = adc_read(A0);
    wet_for = level > WET ? wet_for + 1 : 0;
    if (!leak && wet_for >= 25) /* wet for half a second: not a splash */
    {
      leak = true;
      printf("LEAK: valve closed\r\n");
    }
    if (button_pressed(&reset) && leak)
    {
      if (level > WET)
      {
        printf("still wet (%d)\r\n", level);
      }
      else
      {
        leak = false;
        printf("valve open\r\n");
      }
    }
    pin_write(D7, leak);
    pin_write(D5, !leak);
    pin_write(D6, leak && millis() / 300 % 2);
    tone(D8, leak && millis() % 1000 < 200 ? 1800 : 0);
    if (every(&t, 2000))
    {
      printf("sensor %d\r\n", level);
    }
    wait_ms(20);
  }
}
