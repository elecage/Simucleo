/*
 * Two-axis gimbal: the servos turn against the tilt, so the camera stays
 * level.
 *
 *   D15/D14  MPU-6050 0x68
 *   D9 D10   servos: roll and pitch
 *   B1       locks the present position as "level"
 *
 * Gyroscope and gravity are joined by a complementary filter: the
 * gyroscope is fast but drifts, gravity is steady but noisy.
 */
#include "kit.h"

int main(void)
{
  static Button b1 = {BUTTON};
  Motion m = {0};
  float roll = 0, pitch = 0, roll0 = 0, pitch0 = 0;
  uint32_t t = 0, report = 0;
  kit_init();
  servo_init(D9);
  servo_init(D10);
  mpu_init();
  if (mpu_read(&m))
  {
    roll = m.roll;
    pitch = m.pitch;
  }
  printf("Gimbal: tilt the MPU-6050\r\n");
  while (1)
  {
    if (every(&t, 10) && mpu_read(&m))
    {
      roll = 0.95f * (roll + m.gx * 0.01f) + 0.05f * m.roll;
      pitch = 0.95f * (pitch + m.gy * 0.01f) + 0.05f * m.pitch;
      servo_write(D9, 90 - (roll - roll0));
      servo_write(D10, 90 - (pitch - pitch0));
    }
    if (button_pressed(&b1))
    {
      roll0 = roll;
      pitch0 = pitch;
      printf("level is here\r\n");
    }
    if (every(&report, 500))
    {
      printf("roll %.1f, pitch %.1f\r\n", roll, pitch);
    }
    wait_ms(1);
  }
}
