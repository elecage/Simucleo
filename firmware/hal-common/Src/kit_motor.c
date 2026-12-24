/* kit: encoders, two-input motor drivers, PID and the robot car. See kit.h. */
#include "kit.h"

/* --------------------------------------------------------- encoders */

void encoder_init(Pin a)
{
  TIM_HandleTypeDef h = {0};
  TIM_Encoder_InitTypeDef e = {0};
  GPIO_InitTypeDef g = {0};
  g.Mode = GPIO_MODE_AF_PP;
  g.Pull = GPIO_PULLUP;
  if (a == D7) /* PA8, PA9 */
  {
    __HAL_RCC_TIM1_CLK_ENABLE();
    h.Instance = TIM1;
    g.Pin = GPIO_PIN_8 | GPIO_PIN_9;
    g.Alternate = GPIO_AF1_TIM1;
    HAL_GPIO_Init(GPIOA, &g);
  }
  else /* D5: PB4, PB5 */
  {
    __HAL_RCC_TIM3_CLK_ENABLE();
    h.Instance = TIM3;
    g.Pin = GPIO_PIN_4 | GPIO_PIN_5;
    g.Alternate = GPIO_AF2_TIM3;
    HAL_GPIO_Init(GPIOB, &g);
  }
  h.Init.Period = 0xFFFF;
  e.EncoderMode = TIM_ENCODERMODE_TI12;
  e.IC1Selection = e.IC2Selection = TIM_ICSELECTION_DIRECTTI;
  HAL_TIM_Encoder_Init(&h, &e);
  HAL_TIM_Encoder_Start(&h, TIM_CHANNEL_ALL);
}

int32_t encoder_count(Pin a)
{
  static uint16_t last[2];
  static int32_t total[2];
  int i = a == D7 ? 0 : 1;
  uint16_t now = (uint16_t)(i == 0 ? TIM1->CNT : TIM3->CNT);
  total[i] += (int16_t)(now - last[i]); /* right across the wrap */
  last[i] = now;
  return total[i];
}

/* ----------------------------------------------------------- motors */

void motor_init(Motor m)
{
  pwm_init(m.a, 1000);
  pwm_init(m.b, 1000);
}

void motor_drive(Motor m, float speed)
{
  pwm_write(m.a, speed > 0 ? speed : 0);
  pwm_write(m.b, speed < 0 ? -speed : 0);
}

float pid_step(Pid *c, float target, float measured, float dt)
{
  float error = target - measured;
  /* The derivative of the measurement: no kick when the target jumps. */
  float rate = c->started ? (measured - c->last) / dt : 0;
  c->last = measured;
  c->started = true;
  float integral = c->integral + c->ki * error * dt;
  float out = c->kp * error + integral - c->kd * rate;
  if (out > c->max)
  {
    out = c->max;
    integral = error > 0 ? c->integral : integral;
  }
  else if (out < c->min)
  {
    out = c->min;
    integral = error < 0 ? c->integral : integral;
  }
  c->integral = integral;
  return out;
}

/* -------------------------------------------------------- robot car */

static const Motor LEFT = {D3, D6}, RIGHT = {D5, A3};
static const Pin LINE[5] = {D7, D8, D9, D10, D11};
static volatile int32_t ticks[2];
static bool forward[2] = {true, true};

static void tick_left(void) { ticks[0] += forward[0] ? 1 : -1; }
static void tick_right(void) { ticks[1] += forward[1] ? 1 : -1; }

void robot_init(void)
{
  motor_init(LEFT);
  motor_init(RIGHT);
  for (int i = 0; i < 5; i++)
  {
    pin_in(LINE[i]);
  }
  sonar_init(D12, D4);
  on_edge(A0, BOTH, tick_left);
  on_edge(A1, BOTH, tick_right);
}

void robot_drive(float left, float right)
{
  /* One-wire encoders do not tell the direction: it is the one we drive. */
  if (left != 0)
  {
    forward[0] = left > 0;
  }
  if (right != 0)
  {
    forward[1] = right > 0;
  }
  motor_drive(LEFT, clampf(left, -1, 1));
  motor_drive(RIGHT, clampf(right, -1, 1));
}

int robot_line(void)
{
  int bits = 0;
  for (int i = 0; i < 5; i++)
  {
    bits |= pin_read(LINE[i]) << i;
  }
  return bits;
}

bool robot_line_position(float *pos)
{
  int bits = robot_line(), n = 0, sum = 0;
  for (int i = 0; i < 5; i++)
  {
    if (bits >> i & 1)
    {
      n++;
      sum += i - 2;
    }
  }
  if (n == 0)
  {
    return false;
  }
  *pos = (float)sum / (float)n;
  return true;
}

float robot_distance(void)
{
  float d = sonar_read();
  return d < 0 ? 400 : d;
}

void robot_ticks(int32_t *left, int32_t *right)
{
  *left = ticks[0];
  *right = ticks[1];
}
