// Local visual QA of the real onboarding components, without a database login.
import React from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { mkdir, readFile, readdir, writeFile } from 'node:fs/promises'
import { ClientOnboardingForm } from '../components/ClientOnboardingForm'
import { CommerceConnectionForm } from '../components/CommerceForms'

const chunks = await readdir('.next/static/chunks')
const css = (await Promise.all(chunks.filter(file=>file.endsWith('.css')).map(file=>readFile(`.next/static/chunks/${file}`,'utf8')))).join('\n')
const markup = renderToStaticMarkup(<main className="mx-auto max-w-5xl space-y-10 px-6 py-8"><section><h1 className="text-xl font-semibold">Connect a client</h1><ClientOnboardingForm/></section><section className="max-w-2xl border-t border-[var(--color-line)] pt-6"><CommerceConnectionForm slug="preview" newConnectionId="11111111-1111-4111-8111-111111111111" webhookBase="https://app.example.test"/></section></main>)
await mkdir('.verification',{recursive:true})
await writeFile('.verification/commerce-preview.html',`<!doctype html><html lang="en"><head><meta name="viewport" content="width=device-width, initial-scale=1"><meta charset="utf-8"><title>Commerce UI verification</title><style>${css}</style></head><body>${markup}</body></html>`)
