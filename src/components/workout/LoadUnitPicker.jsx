import { useState } from 'react'
import SheetDialog from '../ui/SheetDialog.jsx'
import { changeLoadUnit, loadUnit, loadValue } from '../../lib/setLoad.js'
import Chevron from '../ui/Chevron.jsx'

const options = [
  { value: 'kg', label: 'кг', title: 'Килограммы (кг)' },
  { value: 'lb', label: 'lb', title: 'Фунты (lb)' },
  { value: 'block', label: 'Номер блока', title: 'Номер блока' },
]

export default function LoadUnitPicker({ unit, onChange, sets = [], name }) {
  const selected = options.find(option => option.value === unit) ?? options[0]
  const [target, setTarget] = useState(null)
  const filled = sets.flatMap((set, index) => String(loadValue(set) ?? '').trim() ? [{ set, index }] : [])
  function commit(mode) {
    onChange(target, mode)
    setTarget(null)
  }
  const canConvert = target !== 'block' && filled.every(({ set }) =>
    loadUnit(set) !== 'block' && Number.isFinite(Number(String(loadValue(set)).replace(',', '.'))))
  return <><label className="load-unit">
    <span aria-hidden="true">{selected.label}</span>
    <Chevron toggle size={12} />
    <select aria-label="Единица нагрузки" value={selected.value}
      onPointerDown={event => { event.currentTarget.dataset.pointer = 'true' }}
      onKeyDown={event => { delete event.currentTarget.dataset.pointer }}
      onBlur={event => {
        // Лист вернёт фокус в select. Сохраняем способ ввода до возврата.
        if (!target) delete event.currentTarget.dataset.pointer
      }}
      onChange={event => filled.length ? setTarget(event.target.value) : onChange(event.target.value)}>
      {options.map(option => <option key={option.value} value={option.value}>{option.title}</option>)}
    </select>
  </label>
    {target && <SheetDialog title="Смена единицы нагрузки" onDismiss={() => setTarget(null)} swipeDown>
      <div className="sheet-scroll">
        <p>{name} · подходы {filled.map(({ index }) => index + 1).join(', ')}</p>
        {canConvert && <button className="btn primary full" onClick={() => commit('convert')}>
          Пересчитать вес · {filled.map(({ set }) => loadValue(changeLoadUnit(set, target, 'convert'))).join(' / ')} {options.find(o => o.value === target).label}
        </button>}
        <button className="btn full" onClick={() => commit('keep')}>Оставить числа · {filled.map(({ set }) => loadValue(set)).join(' / ')} {options.find(o => o.value === target).label}</button>
        {!canConvert && <button className="btn full" onClick={() => commit('clear')}>Очистить нагрузку и ввести заново</button>}
      </div>
    </SheetDialog>}</>
}
