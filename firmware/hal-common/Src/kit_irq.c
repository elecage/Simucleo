/* kit: periodic timer interrupts (TIM11) and pin edges (EXTI). See kit.h. */
#include "kit.h"

GPIO_TypeDef *kit_port(Pin p);
uint16_t kit_mask(Pin p);

static void (*tick)(void);
static void (*edge_fn[16])(void);

void timer_every(uint32_t us, void (*fn)(void))
{
  tick = fn;
  __HAL_RCC_TIM11_CLK_ENABLE();
  TIM11->CR1 = 0;
  /* 1 MHz up to 65 ms, 10 kHz above. */
  bool slow = us > 65000;
  TIM11->PSC = SystemCoreClock / (slow ? 10000 : 1000000) - 1;
  TIM11->ARR = (slow ? us / 100 : us) - 1;
  TIM11->EGR = TIM_EGR_UG;
  TIM11->SR = 0;
  TIM11->DIER = TIM_DIER_UIE;
  HAL_NVIC_SetPriority(TIM1_TRG_COM_TIM11_IRQn, 5, 0);
  HAL_NVIC_EnableIRQ(TIM1_TRG_COM_TIM11_IRQn);
  TIM11->CR1 = TIM_CR1_CEN;
}

void TIM1_TRG_COM_TIM11_IRQHandler(void)
{
  if (TIM11->SR & TIM_SR_UIF)
  {
    TIM11->SR = ~TIM_SR_UIF;
    if (tick != NULL)
    {
      tick();
    }
  }
}

void on_edge(Pin p, Edge edge, void (*fn)(void))
{
  uint16_t mask = kit_mask(p);
  int line = __builtin_ctz(mask);
  edge_fn[line] = fn;
  GPIO_InitTypeDef g = {0};
  g.Pin = mask;
  g.Mode = edge == RISING ? GPIO_MODE_IT_RISING : edge == FALLING ? GPIO_MODE_IT_FALLING : GPIO_MODE_IT_RISING_FALLING;
  g.Pull = GPIO_PULLUP;
  HAL_GPIO_Init(kit_port(p), &g);
  IRQn_Type irq = line < 5 ? (IRQn_Type)(EXTI0_IRQn + line) : line < 10 ? EXTI9_5_IRQn : EXTI15_10_IRQn;
  HAL_NVIC_SetPriority(irq, 2, 0);
  HAL_NVIC_EnableIRQ(irq);
}

static void lines(int from, int to)
{
  for (int i = from; i <= to; i++)
  {
    if (EXTI->PR & 1u << i)
    {
      EXTI->PR = 1u << i;
      if (edge_fn[i] != NULL)
      {
        edge_fn[i]();
      }
    }
  }
}

void EXTI0_IRQHandler(void) { lines(0, 0); }
void EXTI1_IRQHandler(void) { lines(1, 1); }
void EXTI2_IRQHandler(void) { lines(2, 2); }
void EXTI3_IRQHandler(void) { lines(3, 3); }
void EXTI4_IRQHandler(void) { lines(4, 4); }
void EXTI9_5_IRQHandler(void) { lines(5, 9); }
void EXTI15_10_IRQHandler(void) { lines(10, 15); }
