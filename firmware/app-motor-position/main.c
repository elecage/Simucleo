/*
 * Position control: the motor turns to an angle and holds it, like a servo
 * without end stops.
 *
 *   Motor with encoder: IA D3, IB D6 (PWM), A D7, B D8 (TIM1 encoder mode)
 *   D4  button to GND: +90°, D5 button to GND: back to 0°
 *
 * Console: "go 720" turns to an angle (two turns).
 */
#include "kit.h"

int main(void)
{
  static Button plus = {D4}, home = {D5};
  const Motor motor = {D3, D6};
  Pid pid = {.kp = 0.012f, .ki = 0.004f, .kd = 0.0012f, .min = -1, .max = 1};
  float target = 0, angle = 0;
  bool arrived = true;
  uint32_t t = 0, near = 0, report = 0;
  char line[24];
  int go;
  kit_init();
  motor_init(motor);
  encoder_init(D7);
  printf("Motor position: go <degrees>\r\n");
  while (1)
  {
    float before = target;
    if (button_pressed(&plus))
    {
      target += 90;
    }
    if (button_pressed(&home))
    {
      target = 0;
    }
    if (console_line(line, sizeof line) && sscanf(line, "go %d", &go) == 1)
    {
      target = (float)go;
    }
    if (target != before)
    {
      arrived = false;
      pid.integral = 0;
      printf("to %.0f\r\n", target);
    }
    if (every(&t, 5))
    {
      angle = (float)encoder_count(D7) * 360 / 1320;
      float error = target - angle;
      float out = pid_step(&pid, target, angle, 0.005f);
      motor_drive(motor, fabsf(error) < 1 ? 0 : out);
      if (fabsf(error) > 2)
      {
        near = millis();
      }
      if (!arrived && millis() - near > 200)
      {
        arrived = true;
        printf("arrived: %.1f\r\n", angle);
      }
    }
    if (every(&report, 250) && !arrived)
    {
      printf("%.1f\r\n", angle);
    }
    __WFI(); /* sleep until the next interrupt */
  }
}
