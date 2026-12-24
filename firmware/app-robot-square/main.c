/*
 * Drives a square by counting wheel turns (odometry).
 *
 *   Robot car: motors D3 D6 / D5 A3, wheel encoders A0 (left), A1 (right)
 *
 * 40 ticks a turn and a 20.7 cm wheel: 0.52 cm a tick. For a 90° turn each
 * wheel rolls a quarter of the circle between the wheels (12 cm apart):
 * π · 12 / 4 = 9.4 cm = 18 ticks. A small P controller keeps both wheels
 * equally far.
 */
#include "kit.h"

#define TICKS_PER_CM (40 / 20.73f)

/* Both wheels move by the given ticks (signed), then stop. */
static void move(int left, int right)
{
  int32_t l0, r0, l, r;
  robot_ticks(&l0, &r0);
  int goal = abs(left), sl = left < 0 ? -1 : 1, sr = right < 0 ? -1 : 1;
  while (1)
  {
    robot_ticks(&l, &r);
    int dl = (int)(l - l0) * sl, dr = (int)(r - r0) * sr;
    int todo = goal - (dl + dr) / 2;
    if (todo <= 0)
    {
      break;
    }
    float v = clampf((float)todo * 0.03f, 0.22f, 0.5f); /* slows down at the end */
    float fix = 0.03f * (float)(dl - dr);
    robot_drive((v - fix) * (float)sl, (v + fix) * (float)sr);
    wait_ms(5);
  }
  robot_drive(0, 0);
  wait_ms(300);
}

int main(void)
{
  static Button b1 = {BUTTON};
  kit_init();
  robot_init();
  int side = (int)(40 * TICKS_PER_CM), quarter = (int)(3.1416f * 12 / 4 * TICKS_PER_CM) - 1; /* it rolls on a little */
  wait_ms(500);
  while (1)
  {
    for (int i = 0; i < 4; i++)
    {
      printf("side %d: 40 cm\r\n", i + 1);
      move(side, side);
      move(quarter, -quarter);
    }
    printf("square done. B1 drives another one\r\n");
    while (!button_pressed(&b1))
    {
      wait_ms(5);
    }
  }
}
