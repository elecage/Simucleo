/*
 * Line follower, the simplest way: three cases.
 *
 *   Robot car: motors D3 D6 / D5 A3, line sensors D7–D11 (high = black)
 *
 * Line in the middle: straight on. Line on the left: turn left. Line on
 * the right: turn right. It wobbles; app-line-pid does it smoothly.
 */
#include "kit.h"

int main(void)
{
  kit_init();
  robot_init();
  printf("Line follower: B1 starts\r\n");
  int side = 0; /* where the line was seen last */
  uint32_t t = 0;
  bool run = false;
  static Button b1 = {BUTTON};
  while (1)
  {
    if (button_pressed(&b1) || (!run && millis() > 1000))
    {
      run = true;
    }
    int s = robot_line(); /* bit 0 = far left … bit 4 = far right */
    if (s & 0x03)
    {
      side = -1;
    }
    else if (s & 0x18)
    {
      side = 1;
    }
    else if (s & 0x04)
    {
      side = 0;
    }
    if (!run)
    {
      robot_drive(0, 0);
    }
    else if (side < 0)
    {
      robot_drive(0.1f, 0.45f);
    }
    else if (side > 0)
    {
      robot_drive(0.45f, 0.1f);
    }
    else
    {
      robot_drive(0.45f, 0.45f);
    }
    if (every(&t, 500))
    {
      printf("sensors ");
      for (int i = 0; i < 5; i++)
      {
        putchar(s >> i & 1 ? '#' : '.');
      }
      printf("  %s\r\n", side < 0 ? "left" : side > 0 ? "right" : "straight");
    }
    wait_ms(5);
  }
}
