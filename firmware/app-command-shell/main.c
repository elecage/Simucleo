/*
 * Command shell: try out pins and modules from the console without
 * writing a program — a tool for checking wiring.
 *
 *   help
 *   out D6 1 | in D4 | adc A0 | pwm D6 40 | servo D9 120 | tone D8 440
 *   watch A0   prints it ten times a second (Enter stops)
 *
 * The example circuit has an LED (D6), a servo (D9), a buzzer (D8), a
 * potentiometer (A0) and a button (D4).
 */
#include "kit.h"

/* "D7", "A3" or "BUTTON" to a pin; NO_PIN if it is none. */
static Pin parse(const char *s)
{
  int n = atoi(s + 1);
  if (*s == 'D' && n <= 15)
  {
    return (Pin)(D0 + n);
  }
  if (*s == 'A' && n <= 5)
  {
    return (Pin)(A0 + n);
  }
  return strcmp(s, "BUTTON") == 0 ? BUTTON : NO_PIN;
}

int main(void)
{
  char line[48], cmd[8], name[8];
  Pin watched = NO_PIN;
  uint32_t t = 0;
  kit_init();
  printf("Command shell. Type help.\r\n> ");
  fflush(stdout);
  while (1)
  {
    if (watched != NO_PIN && every(&t, 100))
    {
      printf("%d\r\n", watched >= A0 && watched <= A5 ? adc_read(watched) : pin_read(watched));
    }
    if (!console_line(line, sizeof line))
    {
      wait_ms(5);
      continue;
    }
    watched = NO_PIN;
    printf("%s\r\n", line);
    float v = 0;
    int n = sscanf(line, "%7s %7s %f", cmd, name, &v);
    Pin p = n >= 2 ? parse(name) : NO_PIN;
    if (n == 1 && !strcmp(cmd, "help"))
    {
      printf("out <pin> 0|1, in <pin>, adc <pin>, pwm <pin> <%%>, servo <pin> <deg>, tone <pin> <Hz>, watch <pin>\r\n");
    }
    else if (p == NO_PIN || p == D0 || p == D1) /* D0/D1 are this console */
    {
      printf("? try help\r\n");
    }
    else if (!strcmp(cmd, "out"))
    {
      pin_out(p);
      pin_write(p, v != 0);
      printf("%s = %d\r\n", name, v != 0);
    }
    else if (!strcmp(cmd, "in"))
    {
      pin_in_pullup(p);
      wait_us(10);
      printf("%s = %d\r\n", name, pin_read(p));
    }
    else if (!strcmp(cmd, "adc"))
    {
      printf("%s = %d (%.2f V)\r\n", name, adc_read(p), adc_volts(p));
    }
    else if (!strcmp(cmd, "pwm"))
    {
      pwm_init(p, 1000);
      pwm_write(p, v / 100);
      printf("%s = %.0f %%\r\n", name, v);
    }
    else if (!strcmp(cmd, "servo"))
    {
      servo_init(p);
      servo_write(p, v);
      printf("%s = %.0f degrees\r\n", name, v);
    }
    else if (!strcmp(cmd, "tone"))
    {
      tone(p, (uint32_t)v);
      printf("%s = %.0f Hz\r\n", name, v);
    }
    else if (!strcmp(cmd, "watch"))
    {
      watched = p;
    }
    else
    {
      printf("? try help\r\n");
    }
    printf("> ");
    fflush(stdout);
    __WFI(); /* sleep until the next interrupt */
  }
}
