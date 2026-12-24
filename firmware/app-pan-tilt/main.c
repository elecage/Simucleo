/*
 * Pan-tilt camera head on a joystick.
 *
 *   A0/A1  joystick VRX/VRY, D4 its button (SW)
 *   D9 D10  servos: pan and tilt
 *
 * The stick sets the speed, not the angle, so the head stays where you
 * leave it. The button returns to the centre; holding it starts a patrol.
 */
#include "kit.h"

/* −1…1 with a dead zone: no stick rests exactly at the middle. */
static float axis(Pin p)
{
  float x = ((float)adc_read(p) - 2048) / 2048;
  return fabsf(x) < 0.08f ? 0 : x * fabsf(x); /* squared: fine near the centre */
}

int main(void)
{
  static Button sw = {D4};
  float pan = 90, tilt = 90, phase = 0;
  bool patrol = false;
  uint32_t t = 0, report = 0;
  kit_init();
  servo_init(D9);
  servo_init(D10);
  printf("Pan-tilt head\r\n");
  while (1)
  {
    if (button_held(&sw, 1000))
    {
      patrol = true;
      phase = 0;
      printf("patrol\r\n");
    }
    else if (button_pressed(&sw))
    {
      patrol = false;
      pan = tilt = 90;
      printf("centre\r\n");
    }
    if (every(&t, 20))
    {
      float x = axis(A0), y = axis(A1);
      patrol = patrol && x == 0 && y == 0; /* taking the stick ends it */
      if (patrol)
      {
        phase += 0.015f;
        pan = 90 + 70 * sinf(phase);
        tilt = 80;
      }
      else
      {
        pan = clampf(pan + 3 * x, 0, 180);
        tilt = clampf(tilt + 3 * y, 30, 150); /* the camera would hit its base */
      }
      servo_write(D9, pan);
      servo_write(D10, tilt);
    }
    if (every(&report, 1000))
    {
      printf("pan %.0f, tilt %.0f\r\n", pan, tilt);
    }
    wait_ms(2);
  }
}
