/*
 * Memory game (like Simon): repeat a growing sequence of lights and tones.
 *
 *   LEDs     D6 red, D7 green, D9 blue, D10 yellow
 *   Buttons  D2 red, D3 green, D4 blue, D5 yellow (to GND)
 *   D8  passive buzzer
 */
#include "kit.h"

static const Pin LEDS[4] = {D6, D7, D9, D10};
static const uint32_t NOTES[4] = {330, 392, 494, 587};
static Button buttons[4] = {{D2}, {D3}, {D4}, {D5}};

static void flash(int i, uint32_t ms)
{
  pin_write(LEDS[i], 1);
  beep(D8, NOTES[i], ms);
  pin_write(LEDS[i], 0);
  wait_ms(80);
}

/* The button pressed within 5 s, or -1. */
static int answer(void)
{
  uint32_t t0 = millis();
  while (millis() - t0 < 5000)
  {
    for (int i = 0; i < 4; i++)
    {
      if (button_pressed(&buttons[i]))
      {
        return i;
      }
    }
    wait_ms(2);
  }
  return -1;
}

int main(void)
{
  uint8_t sequence[64];
  int best = 0;
  kit_init();
  for (int i = 0; i < 4; i++)
  {
    pin_out(LEDS[i]);
  }
  while (1)
  {
    int length = 0;
    printf("New game. Best: %d\r\n", best);
    bool ok = true;
    while (ok && length < 64)
    {
      wait_ms(700);
      srand(micros());
      sequence[length++] = (uint8_t)(rand() % 4);
      printf("round %d\r\n", length);
      for (int i = 0; i < length; i++)
      {
        flash(sequence[i], length > 8 ? 150 : 300); /* faster later on */
      }
      for (int i = 0; i < length && ok; i++)
      {
        int a = answer();
        ok = a == sequence[i];
        if (a >= 0)
        {
          flash(a, 150);
        }
      }
    }
    best = length - 1 > best ? length - 1 : best;
    printf("wrong! You remembered %d\r\n", length - 1);
    beep(D8, 150, 700);
    wait_ms(1000);
  }
}
