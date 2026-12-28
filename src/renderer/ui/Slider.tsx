import type { ComponentProps } from 'react'

interface SliderProps extends Omit<ComponentProps<'input'>, 'onChange' | 'type'> {
  onSlide: (value: number) => void
}

export const Slider = ({ onSlide, ...props }: SliderProps) => (
  <input type="range" {...props} onChange={(event) => { onSlide(event.target.valueAsNumber) }} />
)
