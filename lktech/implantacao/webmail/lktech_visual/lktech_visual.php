<?php
/**
 * Visual da LK TECH no webmail (tela de login com a marca e as cores da empresa).
 */
class lktech_visual extends rcube_plugin
{
    public $task = '.*';

    function init()
    {
        $this->include_stylesheet('lktech.css');
    }
}
