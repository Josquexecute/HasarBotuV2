const questions = [
  'Nihai ekspertiz raporunu sigorta şirketinin ekranına yazıp kaydettiniz mi?',
  'Bu dosya için gerekiyorsa ödeme alıcısını ve IBAN’ı kontrol edip sisteme girdiniz mi?',
  'Sigorta şirketinin istediği evrakları ve fotoğrafları doğru dosyaya yüklediniz mi?',
  'Bu dosyada gerekiyorsa parça ve işçilik kalemlerini, tutarları ve onayları kontrol ettiniz mi?',
  'Dosya türüne ve sigorta şirketine özel koşulları gözden geçirip bekleyen zorunlu işlemleri tamamladınız mı?',
]

interface ClosureConfirmation {
  readonly checked: readonly number[]
  readonly complete: boolean
}

export function CaseClosureChecks({ value, onChange, disabled }: {
  value: ClosureConfirmation
  onChange: (value: ClosureConfirmation) => void
  disabled?: boolean
}) {
  return (
    <fieldset className="case-closure-checks" disabled={disabled}>
      <legend>Sigorta ekranındaki işlemler</legend>
      {questions.map((question, index) => (
        <label key={question}>
          <input type="checkbox" checked={value.checked.includes(index)} onChange={(event) => {
            const checked = event.target.checked ? [...value.checked, index] : value.checked.filter((choice) => choice !== index)
            onChange({ checked, complete: checked.length === questions.length })
          }} />
          <span>{question}</span>
        </label>
      ))}
    </fieldset>
  )
}
