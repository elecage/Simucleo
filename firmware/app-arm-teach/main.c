/*
 * Teach a robot arm by hand: turn the knobs, store poses, play them back.
 *
 *   A0 A1    potentiometers: the two joints
 *   D9 D10   servos of the joints
 *   D4  button to GND: store this pose
 *   D5  button to GND: play / stop (held 1 s: forget everything)
 *   D15/D14  AT24C32 EEPROM 0x57: the poses survive a reset
 */
#include "kit.h"

#define MAX 20
#define MAGIC 0x41524D31

static struct { uint32_t magic, count; uint8_t pose[MAX][2]; } memory;

int main(void)
{
  static Button store = {D4}, play = {D5};
  float now[2] = {90, 90};
  bool playing = false;
  uint32_t step = 0, t = 0, arrived = 0;
  kit_init();
  servo_init(D9);
  servo_init(D10);
  if (!eeprom_read(0, &memory, sizeof memory) || memory.magic != MAGIC || memory.count > MAX)
  {
    memory.magic = MAGIC;
    memory.count = 0;
  }
  printf("Teach: %lu poses stored\r\n", (unsigned long)memory.count);
  while (1)
  {
    float knob[2] = {(float)adc_read(A0) / 4095 * 180, (float)adc_read(A1) / 4095 * 180};
    if (button_pressed(&store) && !playing && memory.count < MAX)
    {
      memory.pose[memory.count][0] = (uint8_t)knob[0];
      memory.pose[memory.count][1] = (uint8_t)knob[1];
      memory.count++;
      eeprom_write(0, &memory, sizeof memory);
      printf("pose %lu: %.0f %.0f\r\n", (unsigned long)memory.count, knob[0], knob[1]);
    }
    if (button_held(&play, 1000))
    {
      memory.count = 0;
      playing = false;
      eeprom_write(0, &memory, sizeof memory);
      printf("all poses forgotten\r\n");
    }
    else if (button_pressed(&play))
    {
      playing = !playing && memory.count > 0;
      step = 0;
      printf(playing ? "playing\r\n" : "stopped\r\n");
    }
    if (every(&t, 20))
    {
      bool there = true;
      for (int i = 0; i < 2; i++)
      {
        float goal = playing ? memory.pose[step][i] : knob[i];
        now[i] += clampf(goal - now[i], -2.5f, 2.5f); /* 125° a second */
        there = there && fabsf(goal - now[i]) < 0.5f;
        servo_write(i == 0 ? D9 : D10, now[i]);
      }
      if (!there)
      {
        arrived = millis();
      }
      else if (playing && millis() - arrived > 300)
      {
        printf("step %lu\r\n", (unsigned long)step + 1);
        step = (step + 1) % memory.count;
        arrived = millis();
      }
    }
    wait_ms(2);
  }
}
