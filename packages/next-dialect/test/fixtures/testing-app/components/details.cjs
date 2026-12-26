const { t: translate } = require('next-dialect')

exports.summary = (count) => [translate.locale, translate('basket.count', { count }), translate.dynamic('basket.added')]
