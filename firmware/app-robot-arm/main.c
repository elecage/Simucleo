/*
 * Robot arm with four joints, moved from the console or by a demo.
 *
 *   D15/D14  PCA9685 0x40; servos on channels 0 base, 1 shoulder, 2 elbow,
 *            3 gripper
 *   B1  picks something up on the left and puts it down on the right
 *
 * Console: "base 90", "shoulder 60", "elbow 120", "grip 30", "xy 120 60"
 * All joints start and stop together, on a smooth curve.
 */
#include "kit.h"

enum { BASE, SHOULDER, ELBOW, GRIP };
static float joint[4] = {90, 90, 90, 90};

/* Move to a pose within `ms`; a negative angle leaves a joint alone. */
static void pose(float base, float shoulder, float elbow, float grip, uint32_t ms)
{
  float from[4], to[4] = {base, shoulder, elbow, grip};
  memcpy(from, joint, sizeof from);
  uint32_t t0 = millis();
  float p;
  do
  {
    p = clampf((float)(millis() - t0) / (float)ms, 0, 1);
    float s = p * p * (3 - 2 * p); /* slow, fast, slow */
    for (int i = 0; i < 4; i++)
    {
      if (to[i] >= 0)
      {
        joint[i] = from[i] + (to[i] - from[i]) * s;
        pca_servo(i, joint[i]);
      }
    }
    wait_ms(20);
  } while (p < 1);
}

/* Inverse kinematics of two 100 mm links in the plane of the arm. */
static bool reach(float x, float y)
{
  const float l = 100;
  float d2 = x * x + y * y, c = (d2 - 2 * l * l) / (2 * l * l);
  if (c < -1 || c > 1)
  {
    return false;
  }
  float elbow = acosf(c), shoulder = atan2f(y, x) + elbow / 2; /* equal links */
  pose(-1, shoulder * 57.2958f, 180 - elbow * 57.2958f, -1, 800);
  return true;
}

static void pick_and_place(void)
{
  printf("pick\r\n");
  pose(30, 90, 90, 90, 800);
  pose(30, 45, 60, 90, 700);
  pose(30, 45, 60, 30, 300);
  pose(30, 90, 90, 30, 700);
  printf("place\r\n");
  pose(150, 90, 90, 30, 1000);
  pose(150, 45, 60, 30, 700);
  pose(150, 45, 60, 90, 300);
  pose(90, 90, 90, 90, 1000);
  printf("done\r\n");
}

int main(void)
{
  static Button b1 = {BUTTON};
  char line[32], what[10];
  float a, b;
  kit_init();
  pca_init();
  pose(90, 90, 90, 90, 100);
  printf("Robot arm: base|shoulder|elbow|grip <angle>, xy <mm> <mm>\r\n");
  while (1)
  {
    if (button_pressed(&b1))
    {
      pick_and_place();
    }
    if (console_line(line, sizeof line))
    {
      int n = sscanf(line, "%9s %f %f", what, &a, &b);
      if (n == 3 && !strcmp(what, "xy"))
      {
        printf(reach(a, b) ? "there\r\n" : "out of reach\r\n");
      }
      else if (n == 2)
      {
        a = clampf(a, 0, 180);
        pose(!strcmp(what, "base") ? a : -1, !strcmp(what, "shoulder") ? a : -1, !strcmp(what, "elbow") ? a : -1,
             !strcmp(what, "grip") ? a : -1, 500);
        printf("%.0f %.0f %.0f %.0f\r\n", joint[0], joint[1], joint[2], joint[3]);
      }
    }
    wait_ms(10);
  }
}
