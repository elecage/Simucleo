/*
 * Four-legged robot: a trot from eight servos.
 *
 *   D15/D14  PCA9685 0x40; for each leg a hip (swings) and a knee (lifts):
 *            channels 0/1 front left, 2/3 front right, 4/5 back left,
 *            6/7 back right
 *   D2   IR remote receiver: arrows drive, OK stops
 *   B1   walk / stand
 *
 * Diagonal legs move together, the two pairs half a step apart, so two
 * feet are always on the ground.
 */
#include "kit.h"

int main(void)
{
  static Button b1 = {BUTTON};
  float phase = 0, speed = 0, turn = 0, stride = 0;
  uint32_t t = 0;
  kit_init();
  pca_init();
  ir_init(D2);
  printf("Quadruped: B1 or the remote's arrows\r\n");
  while (1)
  {
    int key = ir_key();
    if (button_pressed(&b1))
    {
      key = speed == 0 ? 0x18 : 0x1C;
      turn = 0;
    }
    if (key >= 0)
    {
      speed = key == 0x18 ? 1 : key == 0x52 ? -1 : key == 0x1C ? 0 : 0.6f;
      turn = key == 0x08 ? -1 : key == 0x5A ? 1 : 0; /* left, right */
      printf(speed == 0 ? "stand\r\n" : turn < 0 ? "left\r\n" : turn > 0 ? "right\r\n" : speed > 0 ? "forward\r\n" : "back\r\n");
    }
    if (every(&t, 20))
    {
      stride += clampf((speed != 0 ? 1.0f : 0.0f) - stride, -0.05f, 0.05f); /* ease in and out */
      phase += 0.1f * speed;
      for (int leg = 0; leg < 4; leg++)
      {
        bool right = leg & 1;
        float p = phase + (leg == 0 || leg == 3 ? 0 : 3.1416f); /* diagonal pairs */
        float side = right ? -1 : 1;                             /* mirrored servos */
        float swing = 25 * stride * cosf(p) * (1 - 0.7f * clampf(right ? turn : -turn, 0, 1));
        float lift = 30 * stride * clampf(-sinf(p) * (speed < 0 ? -1.0f : 1.0f), 0, 1); /* only while swinging forward */
        pca_servo(2 * leg, 90 + side * swing);
        pca_servo(2 * leg + 1, 90 + side * lift);
      }
    }
    wait_ms(2);
  }
}
