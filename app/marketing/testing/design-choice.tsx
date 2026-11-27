/** The one choice on the form that changes what the result is allowed to mean. */
export function DesignChoice({ value }: { value: 'observational' | 'controlled' }) {
  return (
    <fieldset className="flex flex-col gap-2 rounded border border-[var(--color-line)] p-3">
      <legend className="px-1 text-xs font-medium text-[var(--color-muted)]">Design</legend>
      <label className="flex items-start gap-2 text-sm">
        <input type="radio" name="design" value="observational" defaultChecked={value === 'observational'} className="mt-1" />
        <span>
          <strong className="font-medium">Observational</strong> — the variants run together and the platform decides who sees which. This is every test run as several ads inside one Meta ad set. It shows what happened; a difference between ads is not a measured effect, because the audiences were not the same. It is not an A/B test and is never called one here.
        </span>
      </label>
      <label className="flex items-start gap-2 text-sm">
        <input type="radio" name="design" value="controlled" defaultChecked={value === 'controlled'} className="mt-1" />
        <span>
          <strong className="font-medium">Controlled</strong> — people are split between the variants by something other than the platform&apos;s optimisation: a Meta A/B test with a holdout split, an even split of landing page traffic, alternating weeks of a follow-up process. Only this design can support a comparison with a significance test.
        </span>
      </label>
    </fieldset>
  )
}
