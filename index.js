const express = require('express');
const axios = require('axios');
const cheerio = require('cheerio');
const puppeteer = require('puppeteer');
const archiver = require('archiver');
const fs = require('fs');
const path = require('path');

const app = express();
const PORT = process.env.PORT || 8080;

// 解析 JSON 请求体
app.use(express.json());
// 解析 URL 编码的请求体
app.use(express.urlencoded({ extended: true }));
// 提供静态文件
app.use(express.static('public'));

// 生成随机文件名
function generateRandomFileName(extension) {
  return `${Date.now()}_${Math.floor(Math.random() * 10000)}.${extension}`;
}

// 确保目录存在
function ensureDirectoryExists(dir) {
  if (!fs.existsSync(dir)) {
    fs.mkdirSync(dir, { recursive: true });
  }
}

// 解析小红书短链接
async function resolveXhsShortLink(shortUrl) {
  try {
    // 允许自动重定向，最多3次
    const response = await axios.get(shortUrl, {
      maxRedirects: 3,
      validateStatus: (status) => status >= 200 && status < 400,
      headers: {
        'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/91.0.4472.124 Safari/537.36',
        'Accept': 'text/html,application/xhtml+xml,application/xml;q=0.9,image/avif,image/webp,*/*;q=0.8',
        'Accept-Language': 'zh-CN,zh;q=0.9,en;q=0.8',
        'Connection': 'keep-alive'
      }
    });
    
    // 返回最终的 URL
    return response.request.res.responseUrl || response.config.url;
  } catch (error) {
    if (error.response && error.response.headers.location) {
      return error.response.headers.location;
    }
    throw error;
  }
}

// 生成随机延迟
function randomDelay(min, max) {
  return new Promise(resolve => setTimeout(resolve, Math.floor(Math.random() * (max - min + 1)) + min));
}

// 抓取小红书笔记中的图片
async function scrapeXhsImages(url) {
  try {
    console.log('解析后的 URL:', url);
    
    // 尝试使用 Puppeteer 模拟浏览器行为
    try {
      const browser = await puppeteer.launch({
        headless: true,
        args: ['--no-sandbox', '--disable-setuid-sandbox', '--disable-dev-shm-usage']
      });
      const page = await browser.newPage();
      
      // 设置用户代理
      await page.setUserAgent('Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/91.0.4472.124 Safari/537.36');
      
      // 导航到页面
      await page.goto(url, { waitUntil: 'networkidle2', timeout: 30000 });
      
      // 等待页面加载完成
      await page.waitForTimeout(3000);
      
      // 提取图片链接
      const images = await page.evaluate(() => {
        const imgElements = document.querySelectorAll('img');
        return Array.from(imgElements).map(img => img.src).filter(src => src && !src.includes('base64'));
      });
      
      console.log('使用 Puppeteer 找到图片:', images);
      
      await browser.close();
      
      if (images.length > 0) {
        return images;
      }
    } catch (puppeteerError) {
      console.error('Puppeteer 失败:', puppeteerError);
    }
    
    // 如果 Puppeteer 失败，使用 axios 作为备选方案
    console.log('尝试使用 axios 作为备选方案');
    
    // 添加随机延迟
    await randomDelay(1000, 3000);
    
    // 生成随机的 Accept-Language 值
    const acceptLanguages = [
      'zh-CN,zh;q=0.9,en;q=0.8',
      'zh-CN,zh;q=0.9',
      'en-US,en;q=0.9,zh-CN;q=0.8'
    ];
    const randomAcceptLanguage = acceptLanguages[Math.floor(Math.random() * acceptLanguages.length)];
    
    const response = await axios.get(url, {
      headers: {
        'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/91.0.4472.124 Safari/537.36',
        'Accept': 'text/html,application/xhtml+xml,application/xml;q=0.9,image/avif,image/webp,*/*;q=0.8',
        'Accept-Language': randomAcceptLanguage,
        'Accept-Encoding': 'gzip, deflate, br',
        'Connection': 'keep-alive',
        'Upgrade-Insecure-Requests': '1',
        'Cache-Control': 'max-age=0',
        'Referer': 'https://www.xiaohongshu.com/',
        'DNT': '1',
        'Sec-Fetch-Dest': 'document',
        'Sec-Fetch-Mode': 'navigate',
        'Sec-Fetch-Site': 'same-origin',
        'Sec-Fetch-User': '?1'
      },
      timeout: 10000,
      withCredentials: true
    });
    
    console.log('页面状态码:', response.status);
    
    const $ = cheerio.load(response.data);
    
    // 提取所有图片链接
    const images = [];
    
    // 尝试多种选择器获取图片
    const selectors = [
      'img[src^="https://"]',
      'img[src^="http://"]',
      'img'
    ];
    
    for (const selector of selectors) {
      const elements = $(selector);
      console.log(`选择器 ${selector} 找到 ${elements.length} 个元素`);
      
      elements.each((index, element) => {
        const src = $(element).attr('src');
        if (src && !src.includes('base64') && !images.includes(src)) {
          images.push(src);
          console.log('找到图片:', src);
        }
      });
    }
    
    // 尝试从页面中提取所有可能的图片链接
    if (images.length === 0) {
      console.log('尝试从页面中提取所有可能的图片链接');
      
      // 提取页面的所有内容
      const pageContent = response.data;
      
      // 尝试匹配各种格式的图片 URL
      const imagePatterns = [
        // 标准图片 URL
        /https:\/\/[^"\'\s]+\.(jpg|jpeg|png|gif|webp)/gi,
        // 可能被编码的图片 URL
        /https:\/\/[^"\'\s]+/gi,
        // 可能在 JavaScript 对象中的图片 URL
        /"(https:\/\/[^"\']+\.(jpg|jpeg|png|gif|webp))"/gi,
        /'(https:\/\/[^'\']+\.(jpg|jpeg|png|gif|webp))'/gi,
        // 可能在数组中的图片 URL
        /\[("|')(https:\/\/[^"\']+\.(jpg|jpeg|png|gif|webp))("|')\]/gi
      ];
      
      for (const pattern of imagePatterns) {
        let match;
        while ((match = pattern.exec(pageContent)) !== null) {
          // 提取匹配到的 URL
          let imageUrl = match[0];
          
          // 清理 URL，去除引号和其他特殊字符
          imageUrl = imageUrl.replace(/["'\[\]]/g, '');
          
          // 检查是否是有效的图片 URL
          if (
            imageUrl && 
            !imageUrl.includes('base64') && 
            !images.includes(imageUrl) &&
            (imageUrl.endsWith('.jpg') || 
             imageUrl.endsWith('.jpeg') || 
             imageUrl.endsWith('.png') || 
             imageUrl.endsWith('.gif') || 
             imageUrl.endsWith('.webp'))
          ) {
            images.push(imageUrl);
            console.log('找到图片:', imageUrl);
          }
        }
      }
      
      // 尝试从页面中提取可能的图片数据
      console.log('尝试从页面中提取可能的图片数据');
      
      // 查找包含图片数据的脚本标签
      $('script').each((index, element) => {
        const scriptText = $(element).text();
        
        // 尝试匹配图片 URL
        const imagePattern = /https:\/\/[^"\'\s]+\.(jpg|jpeg|png|gif|webp)/gi;
        let match;
        while ((match = imagePattern.exec(scriptText)) !== null) {
          const imageUrl = match[0];
          if (!imageUrl.includes('base64') && !images.includes(imageUrl)) {
            images.push(imageUrl);
            console.log('从脚本中找到图片:', imageUrl);
          }
        }
      });
    }
    
    return images;
  } catch (error) {
    console.error('抓取图片失败:', error);
    throw error;
  }
}

// 下载图片到本地
async function downloadImages(images) {
  const tempDir = path.join(__dirname, 'temp');
  ensureDirectoryExists(tempDir);
  
  const downloadedFiles = [];
  
  for (const imgUrl of images) {
    try {
      const response = await axios.get(imgUrl, { responseType: 'arraybuffer' });
      const extension = imgUrl.split('.').pop();
      const fileName = generateRandomFileName(extension);
      const filePath = path.join(tempDir, fileName);
      
      fs.writeFileSync(filePath, response.data);
      downloadedFiles.push(filePath);
    } catch (error) {
      console.error(`下载图片失败: ${imgUrl}`, error);
    }
  }
  
  return downloadedFiles;
}

// 打包图片为 ZIP 文件
async function createZipFile(files) {
  const tempDir = path.join(__dirname, 'temp');
  ensureDirectoryExists(tempDir);
  
  const zipFileName = generateRandomFileName('zip');
  const zipFilePath = path.join(tempDir, zipFileName);
  
  const output = fs.createWriteStream(zipFilePath);
  const archive = archiver('zip', { zlib: { level: 9 } });
  
  return new Promise((resolve, reject) => {
    output.on('close', () => {
      resolve(zipFilePath);
    });
    
    archive.on('error', (err) => {
      reject(err);
    });
    
    archive.pipe(output);
    
    for (const file of files) {
      archive.file(file, { name: path.basename(file) });
    }
    
    archive.finalize();
  });
}

// 清理临时文件
function cleanTempFiles(files) {
  for (const file of files) {
    try {
      if (fs.existsSync(file)) {
        fs.unlinkSync(file);
      }
    } catch (error) {
      console.error(`清理文件失败: ${file}`, error);
    }
  }
}

// 网页界面
app.get('/', (req, res) => {
  res.send(`
    <!DOCTYPE html>
    <html lang="zh-CN">
    <head>
      <meta charset="UTF-8">
      <meta name="viewport" content="width=device-width, initial-scale=1.0">
      <title>小红书图片下载器</title>
      <style>
        body {
          font-family: Arial, sans-serif;
          max-width: 800px;
          margin: 0 auto;
          padding: 20px;
          background-color: #f5f5f5;
        }
        .container {
          background-color: white;
          padding: 30px;
          border-radius: 8px;
          box-shadow: 0 2px 10px rgba(0,0,0,0.1);
        }
        h1 {
          text-align: center;
          color: #ff2442;
        }
        form {
          margin-top: 20px;
        }
        input[type="text"] {
          width: 100%;
          padding: 10px;
          font-size: 16px;
          border: 1px solid #ddd;
          border-radius: 4px;
          margin-bottom: 10px;
        }
        button {
          background-color: #ff2442;
          color: white;
          border: none;
          padding: 10px 20px;
          font-size: 16px;
          border-radius: 4px;
          cursor: pointer;
        }
        button:hover {
          background-color: #e01e3a;
        }
        .result {
          margin-top: 20px;
          padding: 10px;
          border: 1px solid #ddd;
          border-radius: 4px;
        }
        .images-container {
          display: flex;
          flex-wrap: wrap;
          gap: 10px;
          margin-top: 10px;
        }
        .image-item {
          flex: 1 1 calc(33.333% - 10px);
          max-width: calc(33.333% - 10px);
        }
        .image-item img {
          width: 100%;
          height: auto;
          border-radius: 4px;
          box-shadow: 0 2px 4px rgba(0,0,0,0.1);
        }
        .loading {
          display: inline-block;
          width: 20px;
          height: 20px;
          border: 3px solid rgba(255,255,255,.3);
          border-radius: 50%;
          border-top-color: #fff;
          animation: spin 1s ease-in-out infinite;
        }
        @keyframes spin {
          to { transform: rotate(360deg); }
        }
        #loading {
          display: none;
        }
      </style>
    </head>
    <body>
      <div class="container">
        <h1>小红书图片下载器</h1>
        <form id="downloadForm">
          <input type="text" id="shortUrl" placeholder="输入小红书短链接，例如：http://xhslink.com/o/65oCGpTPrFm" required>
          <button type="submit">
            <span id="loading" class="loading"></span>
            <span id="buttonText">下载图片</span>
          </button>
        </form>
        <div id="result" class="result"></div>
      </div>
      <script>
        document.getElementById('downloadForm').addEventListener('submit', async (e) => {
          e.preventDefault();
          const shortUrl = document.getElementById('shortUrl').value;
          const resultDiv = document.getElementById('result');
          const loading = document.getElementById('loading');
          const buttonText = document.getElementById('buttonText');
          
          loading.style.display = 'inline-block';
          buttonText.style.display = 'none';
          resultDiv.innerHTML = '';
          
          try {
            const response = await fetch('/api/download', {
              method: 'POST',
              headers: {
                'Content-Type': 'application/json'
              },
              body: JSON.stringify({ shortUrl })
            });
            
            const data = await response.json();
            
            if (data.success) {
              let imagesHtml = "<h3>下载成功！</h3><p>找到 " + data.imageCount + " 张图片</p><div class='images-container'>";
              data.images.forEach((image, index) => {
                imagesHtml += "<div class='image-item'><img src='" + image + "' alt='Image " + (index + 1) + "' style='max-width: 100%; margin: 10px 0;'></div>";
              });
              imagesHtml += "</div>";
              resultDiv.innerHTML = imagesHtml;
            } else {
              resultDiv.innerHTML = "<h3>错误：</h3><p>" + data.error + "</p>";
            }
          } catch (error) {
            resultDiv.innerHTML = "<h3>错误：</h3><p>网络请求失败，请稍后重试</p>";
          } finally {
            loading.style.display = 'none';
            buttonText.style.display = 'inline';
          }
        });
      </script>
    </body>
    </html>
  `);
});

// API 接口
app.post('/api/download', async (req, res) => {
  const { shortUrl } = req.body;
  
  if (!shortUrl) {
    return res.json({ success: false, error: '缺少短链接参数' });
  }
  
  try {
    // 解析短链接
    const longUrl = await resolveXhsShortLink(shortUrl);
    
    // 抓取图片
    const images = await scrapeXhsImages(longUrl);
    
    if (images.length === 0) {
      return res.json({ success: false, error: '未找到图片' });
    }
    
    res.json({
      success: true,
      imageCount: images.length,
      images: images
    });
  } catch (error) {
    console.error('API 错误:', error);
    res.json({ success: false, error: '处理失败，请稍后重试' });
  }
});

// 提供 ZIP 文件下载
app.get('/download/:fileName', (req, res) => {
  const { fileName } = req.params;
  const filePath = path.join(__dirname, 'temp', fileName);
  
  if (fs.existsSync(filePath)) {
    res.download(filePath, (err) => {
      if (err) {
        console.error('下载错误:', err);
      }
      // 下载完成后删除文件
      setTimeout(() => {
        if (fs.existsSync(filePath)) {
          fs.unlinkSync(filePath);
        }
      }, 10000);
    });
  } else {
    res.status(404).send('文件不存在');
  }
});

// 启动服务器
app.listen(PORT, () => {
  console.log(`服务器运行在 http://localhost:${PORT}`);
});