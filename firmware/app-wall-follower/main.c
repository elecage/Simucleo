/*
 * Wall follower: keeps about 10 cm from the wall on its right, as a robot
 * vacuum does along the skirting board.
 *
 *   Robot car: motors D3 D6 / D5 A3, ultrasonic TRIG D12, ECHO D4; its
 *   sensor looks 60 degrees to the right (the part's "look" setting)
 *
 * Looking slightly ahead it sees a corner early, and turning towards the
 * wall shortens the beam: that alone keeps it from swinging much.
 */
#include "kit.h"

#define WANTED 12.0f /* along the slanted beam: a gap of about 10 cm */

int main(void)
{
  float d, last, rate = 0;
  uint32_t t = 0, report = 0;
  kit_init();
  robot_init();
  d = last = robot_distance();
  printf("Wall follower: %.0f cm\r\n", WANTED);
  while (1)
  {
    if (every(&t, 40))
    {
      d = clampf(robot_distance(), 0, 20); /* past a corner: not 4 m */
      rate += ((d - last) / 0.04f - rate) * 0.4f;
      last = d;
      float steer = clampf(0.025f * (d - WANTED) + 0.01f * rate, -0.2f, 0.16f);
      robot_drive(0.4f + steer, 0.4f - steer);
    }
    if (every(&report, 500))
    {
      printf("wall at %.1f cm\r\n", d);
    }
    __WFI(); /* sleep until the next interrupt */
  }
}
