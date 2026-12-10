import { plural } from '../../lib/plural.js'

// Липкая кнопка «Сохранить» композера (fixed над таббаром, чтобы не уезжала вниз
// на длинной тренировке) + спейсер, позволяющий проскроллить последний элемент
// выше кнопки. Презентационная: состояние сохранения и обработчик — от WorkoutScreen.
//
export default function SaveBar({ canSave, saving, totalSets, skippedSets = 0, missingWeights = 0, issue, onCheck, onSave }) {
  const weightLabel = issue?.metric === 'distance' ? 'дистанцию' : 'нагрузку'
  const repsLabel = ['time', 'distance'].includes(issue?.metric) ? 'время' : 'повторы'
  return <>
    <div className={'wk-save-spacer' + (issue ? ' with-note' : '')} aria-hidden="true" />
    <div className="wk-save-bar">
      {issue && <div className="wk-skip-note">
        <span role="status">{missingWeights ? 'Заполни нагрузку' : skippedSets + ' ' + plural(skippedSets, 'подход будет пропущен', 'подхода будут пропущены', 'подходов будут пропущены')}.
          {' '}{issue.exercise.name}, подход {issue.index + 1} — проверь {issue.field === 'weight' ? weightLabel : repsLabel}.</span>
        <button className="link-btn" onClick={onCheck}>Проверить</button>
      </div>}
      <button className="btn primary full save-btn" disabled={!canSave} onClick={onSave}>
        {saving ? 'Сохранение…' : totalSets ? 'Сохранить ' + totalSets + ' ' + plural(totalSets, 'подход', 'подхода', 'подходов') : 'Сохранить'}
      </button>
    </div>
  </>
}
