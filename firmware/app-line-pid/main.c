/*
 * Line follower with a PD controller: steers in proportion to how far off
 * the line it is, and brakes in curves.
 *
 *   Robot car: motors D3 D6 / D5 A3, line sensors D7–D11
 *
 * Console: "kp 0.25", "kd 0.02", "speed 0.6" tune it while it drives.
 */
#include "kit.h"

int main(void)
{
  float kp = 0.22f, kd = 0.02f, speed = 0.6f, error = 0, last_error = 0, rate = 0, value;
  uint32_t t = 0, report = 0, lost = 0;
  char line[24], what[8];
  kit_init();
  robot_init();
  printf("PD line follower: kp, kd, speed\r\n");
  while (1)
  {
    if (every(&t, 10))
    {
      float pos;
      if (robot_line_position(&pos))
      {
        error = pos;
        lost = millis();
      }
      else
      {
        error = error < 0 ? -2.5f : 2.5f; /* lost: keep turning to the side it left */
      }
      /* The position jumps in steps of half a sensor: smooth its rate. */
      rate += ((error - last_error) / 0.01f - rate) * 0.2f;
      last_error = error;
      float steer = kp * error + kd * rate;
      float forward = speed * (1 - 0.25f * fabsf(error));
      if (millis() - lost > 2000)
      {
        forward = steer = 0; /* no line at all: stop */
      }
      robot_drive(forward + steer, forward - steer);
    }
    if (console_line(line, sizeof line) && sscanf(line, "%7s %f", what, &value) == 2)
    {
      if (!strcmp(what, "kp")) kp = value;
      if (!strcmp(what, "kd")) kd = value;
      if (!strcmp(what, "speed")) speed = value;
      printf("kp %.2f kd %.3f speed %.2f\r\n", kp, kd, speed);
    }
    if (every(&report, 500))
    {
      int32_t l, r;
      robot_ticks(&l, &r);
      printf("error %.1f, driven %.0f cm\r\n", error, (float)(l + r) / 2 / 40 * 20.7f);
    }
    __WFI(); /* sleep until the next interrupt */
  }
}
