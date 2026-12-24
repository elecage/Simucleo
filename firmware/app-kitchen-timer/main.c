/*
 * Kitchen timer: turn the knob to set the time, press to start.
 *
 *   D7/D8  rotary encoder CLK/DT (TIM1 encoder mode), D4 its push button
 *   D9/D10 TM1637 display CLK/DIO
 *   D6     passive buzzer
 *
 * One detent is 5 seconds; turning fast counts more.
 */
#include "kit.h"

typedef enum { SETTING, RUN, RING } State;

int main(void)
{
  static Button knob = {D4};
  State state = SETTING;
  int seconds = 0;
  int32_t last = 0;
  uint32_t end = 0, t = 0;
  kit_init();
  encoder_init(D7);
  tm1637_init(D9, D10);
  printf("Kitchen timer: turn, then press\r\n");
  while (1)
  {
    int32_t detent = encoder_count(D7) / 4;
    int d = (int)(detent - last);
    last = detent;
    bool press = button_pressed(&knob);
    switch (state)
    {
      case SETTING:
        if (d != 0)
        {
          seconds += d * (abs(d) > 2 ? 30 : 5);
          seconds = seconds < 0 ? 0 : seconds > 5999 ? 5999 : seconds;
        }
        if (press && seconds > 0)
        {
          end = millis() + (uint32_t)seconds * 1000;
          state = RUN;
          printf("start %d:%02d\r\n", seconds / 60, seconds % 60);
        }
        break;
      case RUN:
        seconds = (int)(end - millis() + 999) / 1000;
        if (press)
        {
          state = SETTING;
          printf("stopped at %d:%02d\r\n", seconds / 60, seconds % 60);
        }
        else if ((int32_t)(end - millis()) <= 0)
        {
          seconds = 0;
          state = RING;
          printf("ready!\r\n");
        }
        break;
      case RING:
        tone(D6, millis() % 500 < 250 ? 2500 : 0);
        if (press || d != 0)
        {
          tone(D6, 0);
          state = SETTING;
        }
        break;
    }
    if (every(&t, 100))
    {
      tm1637_time(seconds / 60, seconds % 60, state != RUN || millis() / 500 % 2);
    }
    wait_ms(5);
  }
}
