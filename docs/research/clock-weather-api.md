# 时间组件：天气数据源核对

- **推荐和风天气。**[按量计费定价](https://dev.qweather.com/docs/finance/pricing/)列出的天气预报、GeoAPI 等同一价格组按合计请求量计价，每自然月前 50,000 次为 0 元，超额按阶梯收费。免费额度不等于匿名访问或不限量。
- [每日天气预报](https://dev.qweather.com/docs/api/weather/weather-daily-forecast/)提供昼夜各自的最高、最低温及天气现象；界面展示当日低高温和昼夜天气，按所选地区的预报时段口径取值。[城市搜索](https://dev.qweather.com/docs/api/geoapi/city-lookup/)支持以名称查询地区，可用上级行政区区分同名结果。
- [项目和凭据](https://dev.qweather.com/docs/configuration/project-and-key/)及[身份认证](https://dev.qweather.com/docs/configuration/authentication/)说明调用需要 API Host 和认证。客户端发布包不应内置共享凭据；首版可由用户自行配置。官方预告自 2027 年 1 月 1 日起对 API Key 认证施加每日请求量限制。
- [注明来源](https://dev.qweather.com/docs/terms/attribution/)要求在展示数据的页面或视图清晰显示「和风天气」或「QWeather」，以及响应附带的全部归因（如有）。
- **备选高德。**[天气查询 API](https://lbs.amap.com/api/webservice/guide/api/weatherinfo/)需要 Key，预报字段定义为白天／晚上温度和天气现象，并未明确承诺严格的日最高／最低温，因此不优先选用。

## 无需注册或配置密钥的选择

- **Open-Meteo** 的[免费接口](https://open-meteo.com/en/pricing)面向非商业用途，无需账户或密钥，每天限 10,000 次且不承诺可用率；[条款](https://open-meteo.com/en/terms)要求归因。商业用途不能使用免费公共接口。
- 从当前开发环境实际请求了杭州[每日预报](https://open-meteo.com/en/docs)，返回最低温、最高温和天气代码；其[地名接口](https://open-meteo.com/en/docs/geocoding-api)能查到杭州及同名地区，但用「西湖区」「朝阳区」未返回结果。首版若选这套，建议只承诺城市级选择，列表显示省份区分同名。尚未验证国内不同运营商的长期可用性。

和风天气已核对官方文档，未持凭据发起实际天气请求。
