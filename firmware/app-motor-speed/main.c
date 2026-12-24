/*
 * Motor speed control: PID keeps the rpm whatever the load.
 *
 *   Motor with encoder: IA D3, IB D6 (PWM), A D7, B D8 (TIM1 encoder mode)
 *   A0  potentiometer: 0–180 rpm
 *   D15/D14  SSD1306 OLED
 *   B1  PID on / off (off = plain PWM), to compare
 *
 * Change the motor's load: without the PID the speed drops.
 */
#include "kit.h"

int main(void)
{
  static Button b1 = {BUTTON};
  const Motor motor = {D3, D6};
  Pid pid = {.kp = 0.004f, .ki = 0.03f, .kd = 0, .min = 0, .max = 1};
  bool closed = true;
  float rpm = 0, target = 0, duty = 0;
  int32_t last = 0;
  uint32_t t = 0, show = 0;
  kit_init();
  motor_init(motor);
  encoder_init(D7);
  oled_init();
  printf("Motor speed: B1 switches the PID\r\n");
  while (1)
  {
    if (button_pressed(&b1))
    {
      closed = !closed;
      pid.integral = duty; /* no jump when it is switched on */
      printf("PID %s\r\n", closed ? "on" : "off");
    }
    if (every(&t, 20))
    {
      target = (float)adc_read(A0) / 4095 * 180;
      int32_t now = encoder_count(D7);
      /* 1320 counts a turn, 50 times a second. */
      rpm += ((float)(now - last) / 1320 * 3000 - rpm) * 0.4f;
      last = now;
      duty = closed ? pid_step(&pid, target, rpm, 0.02f) : target / 200;
      motor_drive(motor, duty);
    }
    if (every(&show, 200))
    {
      oled_clear();
      oled_text(0, 0, 2, "%.0f rpm", rpm);
      oled_text(0, 20, 1, "target %.0f", target);
      oled_text(0, 34, 1, "PWM %.0f%%  PID %s", duty * 100, closed ? "on" : "off");
      oled_bar(0, 48, 128, 12, rpm / 200);
      oled_show();
      printf("target %.0f, rpm %.0f, pwm %.0f\r\n", target, rpm, duty * 100);
    }
    __WFI(); /* sleep until the next interrupt */
  }
}
