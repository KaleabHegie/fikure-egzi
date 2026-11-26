const { put } = vi.hoisted(() => ({ put: vi.fn() }))
vi.mock('@/lib/api/client', () => ({ http: { put }, api: {} }))

import { permissionsApi } from './permissions-api'

describe('permissionsApi.uploadEvidence', () => {
  it('sends the file as multipart, not JSON (the server otherwise gets no file)', async () => {
    put.mockResolvedValue({ data: { data: { id: 6 } } })
    const file = new File(['x'], 'letter.jpg', { type: 'image/jpeg' })
    await expect(permissionsApi.uploadEvidence(6, file)).resolves.toEqual({ id: 6 })
    const [url, body, config] = put.mock.calls[0]!
    expect(url).toBe('/attendance/late-permissions/6/evidence')
    expect(body).toBeInstanceOf(FormData)
    expect((body as FormData).get('file')).toBe(file)
    // Undefined lets the browser set multipart/form-data with its boundary.
    expect(config).toEqual({ headers: { 'Content-Type': undefined } })
  })
})
