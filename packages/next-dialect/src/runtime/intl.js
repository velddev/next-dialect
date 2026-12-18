function notCompiled(hook) {
  return () => {
    throw new Error(
      `[next-dialect] ${hook} reached the runtime uncompiled; the next-dialect compiler must transform this module (check withDialect and that the file is not excluded).`
    )
  }
}

export const useTranslations = notCompiled('useTranslations')
export const getTranslations = notCompiled('getTranslations')
