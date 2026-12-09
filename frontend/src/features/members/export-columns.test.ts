import { DEFAULT_COLUMNS, loadColumns, ordered, saveColumns, toCsv } from './export-columns'

describe('member export columns', () => {
  beforeEach(() => localStorage.clear())

  it('starts with the columns the list always printed, then remembers the choice in list order', () => {
    expect(loadColumns()).toEqual(DEFAULT_COLUMNS)
    saveColumns(['phone', 'memberCode', 'woreda'])
    expect(loadColumns()).toEqual(['memberCode', 'phone', 'woreda'])
    expect(ordered(['status', 'fullName'])).toEqual(['fullName', 'status'])
  })

  it('ignores a stored choice it no longer knows', () => {
    localStorage.setItem('fe.memberExportColumns', '["gone"]')
    expect(loadColumns()).toEqual(DEFAULT_COLUMNS)
  })

  it('writes a CSV Excel opens with Amharic, quoting commas, quotes and line breaks', async () => {
    const blob = toCsv([
      ['#', 'ስም', 'Notes'],
      ['1', 'አበበ ከበደ', 'Likes "zema", and\nchoir'],
    ])
    const bytes = new Uint8Array(await blob.arrayBuffer())
    // UTF-8 byte-order mark first, so Excel reads the Amharic correctly.
    expect([...bytes.slice(0, 3)]).toEqual([0xef, 0xbb, 0xbf])
    const text = new TextDecoder().decode(bytes.slice(3))
    expect(text).toBe('#,ስም,Notes\r\n1,አበበ ከበደ,"Likes ""zema"", and\nchoir"')
  })
})
